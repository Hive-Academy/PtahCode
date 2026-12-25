/**
 * Specs for ChromeLauncherBrowserCapabilities.
 *
 * Covers:
 *   - session lifecycle: lazy create via ensureSession(), cleanup on close()
 *   - CDP wiring: Page/Network/Runtime/Emulation enable + setDeviceMetricsOverride
 *   - launcher failure (chrome not found) → wrapped error surfaced by navigate()
 *   - CDP connect failure after chrome launch → launcher is killed and error surfaced
 *   - navigate: success path returns final URL/title from Runtime.evaluate
 *   - screenshot: format + quality + captureBeyondViewport plumbing
 *   - evaluate: exceptionDetails mapped to error field
 *   - click/type/getContent: element-not-found paths
 *   - network: buffer fed by requestWillBeSent / responseReceived listeners
 *   - status: connected=false when no session, details when connected
 *   - startRecording / stopRecording: screencast start/stop and reject-when-already-recording
 *   - network guard: private hosts fail before the request goes out, in both modes
 *   - profile mode: launch, own tab, document guard, popups, downloads, typing, close
 *
 * External deps mocked:
 *   - 'chrome-launcher'          → launch(), returns { port, kill }
 *   - 'chrome-remote-interface'  → default export factory, returns the CDP stub
 *                                  of the agent's tab, or of the browser target
 *   - 'jpeg-js' / 'gifenc'       → mocked transitively (screen-recorder.service import)
 *   - 'fs' / 'fs.promises'       → screen-recorder transitive dep
 *   - dns.promises.lookup        → public address, no spec may reach a resolver
 *   - host-resolver-process      → the guard's lookups use dns.promises.lookup
 */

import 'reflect-metadata';
import { promises as dns } from 'node:dns';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  validateBrowserUrl,
  type BrowserProfileLaunch,
} from '../namespace-builders/browser-namespace.builder';
import { ChromeLauncherBrowserCapabilities } from './chrome-launcher-browser-capabilities';
import { ScreenRecorderService } from './screen-recorder.service';

// ---------------------------------------------------------------------------
// Mocks — chrome-launcher + chrome-remote-interface
// ---------------------------------------------------------------------------

jest.mock('chrome-launcher', () => ({
  launch: jest.fn(),
}));

jest.mock('chrome-remote-interface', () => ({
  __esModule: true,
  default: jest.fn(),
}));

// The guard's lookups go to the spied dns.promises.lookup, not to a helper
// process.
jest.mock('../namespace-builders/host-resolver-process', () => ({
  resolverProcessLookup: (host: string, options: { all: true }) =>
    jest
      .requireActual<typeof import('node:dns')>('node:dns')
      .promises.lookup(host, options),
}));

// Transitive deps pulled in by screen-recorder.service import.
jest.mock('jpeg-js', () => ({ decode: jest.fn() }));
jest.mock('gifenc', () => ({
  GIFEncoder: jest.fn(() => ({
    writeFrame: jest.fn(),
    finish: jest.fn(),
    bytes: jest.fn(() => new Uint8Array([0])),
  })),
  quantize: jest.fn(() => [[0, 0, 0]]),
  applyPalette: jest.fn(() => new Uint8Array([0])),
}));

const chromeLauncherMock = require('chrome-launcher') as {
  launch: jest.Mock;
};

const cdpMock = require('chrome-remote-interface') as {
  default: jest.Mock & { New: jest.Mock; Version: jest.Mock };
};

// ---------------------------------------------------------------------------
// CDP stub builder
// ---------------------------------------------------------------------------

interface CdpStubs {
  client: Record<string, unknown>;
  Page: {
    enable: jest.Mock;
    navigate: jest.Mock;
    loadEventFired: jest.Mock;
    getFrameTree: jest.Mock;
    captureScreenshot: jest.Mock;
    startScreencast: jest.Mock;
    stopScreencast: jest.Mock;
    screencastFrame: jest.Mock;
    screencastFrameAck: jest.Mock;
    frameNavigated: jest.Mock;
  };
  Browser: { close: jest.Mock; setDownloadBehavior: jest.Mock };
  on: jest.Mock;
  Network: {
    enable: jest.Mock;
    setBypassServiceWorker: jest.Mock;
    requestWillBeSent: jest.Mock;
    responseReceived: jest.Mock;
    /** Captured listeners so tests can fire events. */
    requestListener?: (params: unknown) => void;
    responseListener?: (params: unknown) => void;
  };
  Runtime: {
    executionContextCreated: jest.Mock;
    executionContextsCleared: jest.Mock;
    enable: jest.Mock;
    evaluate: jest.Mock;
    runIfWaitingForDebugger: jest.Mock;
  };
  Emulation: { setDeviceMetricsOverride: jest.Mock };
  Input: { insertText: jest.Mock };
  Fetch: {
    enable: jest.Mock;
    requestPaused: jest.Mock;
    continueRequest: jest.Mock;
    fulfillRequest: jest.Mock;
    failRequest: jest.Mock;
    listener?: (
      params: {
        requestId: string;
        frameId?: string;
        request?: { url?: string };
        resourceType?: string;
      },
      sessionId?: string,
    ) => Promise<void> | void;
  };
  Target: {
    setAutoAttach: jest.Mock;
    attachedToTarget: jest.Mock;
    closeTarget: jest.Mock;
    detachFromTarget: jest.Mock;
    listener?: (
      params: {
        sessionId?: string;
        waitingForDebugger?: boolean;
        targetInfo?: {
          targetId?: string;
          type?: string;
          subtype?: string;
          openerId?: string;
        };
      },
      parentSessionId?: string,
    ) => Promise<void> | void;
  };
  close: jest.Mock;
}

function buildCdpStubs(): CdpStubs {
  const networkState: CdpStubs['Network'] = {
    enable: jest.fn().mockResolvedValue(undefined),
    setBypassServiceWorker: jest.fn().mockResolvedValue(undefined),
    requestWillBeSent: jest.fn((listener: (p: unknown) => void) => {
      networkState.requestListener = listener;
    }),
    responseReceived: jest.fn((listener: (p: unknown) => void) => {
      networkState.responseListener = listener;
    }),
  };

  const Page = {
    enable: jest.fn().mockResolvedValue(undefined),
    navigate: jest.fn().mockResolvedValue(undefined),
    loadEventFired: jest.fn().mockResolvedValue(undefined),
    getFrameTree: jest.fn().mockResolvedValue({
      frameTree: { frame: { url: 'https://example.com/' } },
    }),
    captureScreenshot: jest.fn().mockResolvedValue({ data: 'BASE64PNG' }),
    startScreencast: jest.fn().mockResolvedValue(undefined),
    stopScreencast: jest.fn().mockResolvedValue(undefined),
    screencastFrame: jest.fn(),
    screencastFrameAck: jest.fn().mockResolvedValue(undefined),
    frameNavigated: jest.fn(),
  };

  const Browser = {
    close: jest.fn().mockResolvedValue(undefined),
    setDownloadBehavior: jest.fn().mockResolvedValue(undefined),
  };
  const on = jest.fn();

  const Runtime = {
    enable: jest.fn().mockResolvedValue(undefined),
    executionContextCreated: jest.fn(),
    executionContextsCleared: jest.fn(),
    runIfWaitingForDebugger: jest.fn().mockResolvedValue(undefined),
    evaluate: jest.fn().mockResolvedValue({
      result: {
        value: JSON.stringify({
          url: 'https://example.com/',
          title: 'Example',
        }),
        type: 'string',
      },
    }),
  };

  const Emulation = {
    setDeviceMetricsOverride: jest.fn().mockResolvedValue(undefined),
  };

  const Input = { insertText: jest.fn().mockResolvedValue(undefined) };

  const Fetch: CdpStubs['Fetch'] = {
    enable: jest.fn().mockResolvedValue(undefined),
    requestPaused: jest.fn(
      (
        listener: (
          params: {
            requestId: string;
            request?: { url?: string };
          },
          sessionId?: string,
        ) => Promise<void> | void,
      ) => {
        Fetch.listener = listener;
      },
    ),
    continueRequest: jest.fn().mockResolvedValue(undefined),
    fulfillRequest: jest.fn().mockResolvedValue(undefined),
    failRequest: jest.fn().mockResolvedValue(undefined),
  };

  const Target: CdpStubs['Target'] = {
    setAutoAttach: jest.fn().mockResolvedValue(undefined),
    attachedToTarget: jest.fn(
      (
        listener: (params: {
          sessionId?: string;
          waitingForDebugger?: boolean;
          targetInfo?: { targetId?: string; type?: string; openerId?: string };
        }) => Promise<void> | void,
      ) => {
        Target.listener = listener;
      },
    ),
    closeTarget: jest.fn().mockResolvedValue(undefined),
    detachFromTarget: jest.fn().mockResolvedValue(undefined),
  };

  const close = jest.fn().mockResolvedValue(undefined);

  const client: Record<string, unknown> = {
    Page,
    Browser,
    on,
    Network: networkState,
    Runtime,
    Emulation,
    Input,
    Fetch,
    Target,
    close,
  };

  return {
    client,
    Page,
    Browser,
    on,
    Network: networkState,
    Runtime,
    Emulation,
    Input,
    Fetch,
    Target,
    close,
  };
}

function primeLaunch(): { kill: jest.Mock } {
  const kill = jest.fn().mockResolvedValue(undefined);
  chromeLauncherMock.launch.mockResolvedValue({ port: 9222, kill });
  return { kill };
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('ChromeLauncherBrowserCapabilities', () => {
  let caps: ChromeLauncherBrowserCapabilities;
  /** Connection to the agent's tab. */
  let cdp: CdpStubs;
  /** Connection to the browser target. Chrome reports popups only here. */
  let browserCdp: CdpStubs;
  let kill: jest.Mock;

  let dnsLookup: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    dnsLookup = jest.spyOn(dns, 'lookup');
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    cdpMock.default.New = jest.fn().mockResolvedValue({ id: 'agent-tab' });
    cdpMock.default.Version = jest
      .fn()
      .mockResolvedValue({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/b' });
    cdp = buildCdpStubs();
    browserCdp = buildCdpStubs();
    ({ kill } = primeLaunch());
    cdpMock.default.mockImplementation(async (options: { target?: string }) =>
      options.target?.startsWith('ws:') ? browserCdp.client : cdp.client,
    );
    caps = new ChromeLauncherBrowserCapabilities(() => '');
  });

  afterEach(async () => {
    await caps.dispose();
    dnsLookup.mockRestore();
  });

  describe('lifecycle — createSession / cleanup', () => {
    it('is not connected until ensureSession() runs', () => {
      expect(caps.isConnected()).toBe(false);
    });

    it('launches Chrome, connects CDP, and enables domains on first navigate()', async () => {
      const result = await caps.navigate('https://example.com/');

      expect(chromeLauncherMock.launch).toHaveBeenCalledTimes(1);
      expect(cdpMock.default).toHaveBeenCalledWith({ port: 9222 });
      expect(cdp.Page.enable).toHaveBeenCalled();
      expect(cdp.Network.enable).toHaveBeenCalled();
      expect(cdp.Runtime.enable).toHaveBeenCalled();
      expect(cdp.Emulation.setDeviceMetricsOverride).toHaveBeenCalledWith(
        expect.objectContaining({ width: 1920, height: 1080 }),
      );
      expect(result.success).toBe(true);
      expect(result.url).toBe('https://example.com/');
      expect(result.title).toBe('Example');
      expect(caps.isConnected()).toBe(true);
    });

    it('re-uses the existing session on subsequent calls (single launch)', async () => {
      await caps.navigate('https://example.com/');
      await caps.navigate('https://example.com/page2');
      expect(chromeLauncherMock.launch).toHaveBeenCalledTimes(1);
    });

    it('close() tears down the CDP client and kills the Chrome process', async () => {
      await caps.navigate('https://example.com/');
      await caps.close();

      expect(cdp.close).toHaveBeenCalled();
      expect(kill).toHaveBeenCalled();
      expect(caps.isConnected()).toBe(false);
    });

    it('launches with default viewport/visibility when no configureSession() was called', async () => {
      await caps.navigate('https://example.com/');

      const launchArgs = chromeLauncherMock.launch.mock.calls[0][0] as {
        chromeFlags: string[];
      };
      expect(launchArgs.chromeFlags).not.toContain('--headless');
      expect(launchArgs.chromeFlags).toContain('--window-size=1920,1080');
      expect(launchArgs).toHaveProperty('prefs', {
        net: { network_prediction_options: 2 },
      });
      expect(launchArgs.chromeFlags).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^--proxy-server=http:\/\/127\.0\.0\.1:\d+$/),
          '--proxy-bypass-list=<-loopback>',
        ]),
      );
      expect(cdp.Emulation.setDeviceMetricsOverride).toHaveBeenCalledWith(
        expect.objectContaining({ width: 1920, height: 1080 }),
      );
    });

    it('keeps the system proxy and says so in the status', async () => {
      const behindProxy = new ChromeLauncherBrowserCapabilities(
        () => '',
        async () => 'PROXY proxy.example:3128',
      );

      await behindProxy.navigate('https://example.com/');

      const launchArgs = chromeLauncherMock.launch.mock.calls[0][0] as {
        chromeFlags: string[];
      };
      expect(launchArgs.chromeFlags.join(' ')).not.toContain('--proxy-server');
      await expect(behindProxy.status()).resolves.toMatchObject({
        network: expect.stringContaining('system proxy is in use'),
      });
      await behindProxy.close();
    });

    it('close() during a sandbox launch also closes that browser', async () => {
      let finishLaunch: () => void = () => undefined;
      const launching = new Promise<void>((resolve) => {
        chromeLauncherMock.launch.mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((done) => {
            finishLaunch = done;
          });
          return { port: 9222, kill };
        });
      });

      const navigation = caps.navigate('https://example.com/');
      await launching;
      const closing = caps.close();
      finishLaunch();
      await closing;

      expect((await navigation).error).toMatch(/closed while it was starting/);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(cdp.Page.navigate).not.toHaveBeenCalled();
    });

    it('honours configureSession() options on the first session (headless + viewport)', async () => {
      caps.configureSession({
        headless: true,
        viewport: { width: 1280, height: 720 },
      });

      await caps.navigate('https://example.com/');

      const launchArgs = chromeLauncherMock.launch.mock.calls[0][0] as {
        chromeFlags: string[];
      };
      expect(launchArgs.chromeFlags).toContain('--headless');
      expect(launchArgs.chromeFlags).toContain('--window-size=1280,720');
      expect(cdp.Emulation.setDeviceMetricsOverride).toHaveBeenCalledWith(
        expect.objectContaining({ width: 1280, height: 720 }),
      );

      const status = await caps.status();
      expect(status.headless).toBe(true);
      expect(status.viewport).toEqual({ width: 1280, height: 720 });
    });

    it('resets to defaults on a subsequent session after close() (cleanup clears _pendingOptions)', async () => {
      caps.configureSession({
        headless: true,
        viewport: { width: 800, height: 600 },
      });
      await caps.navigate('https://example.com/');
      await caps.close();

      // No new configureSession() before second session — should fall back to defaults.
      await caps.navigate('https://example.com/page2');

      const secondLaunchArgs = chromeLauncherMock.launch.mock.calls[1][0] as {
        chromeFlags: string[];
      };
      expect(secondLaunchArgs.chromeFlags).not.toContain('--headless');
      expect(secondLaunchArgs.chromeFlags).toContain('--window-size=1920,1080');
    });
  });

  describe('error paths', () => {
    it('wraps chrome-launcher failures in a "Chrome/Chromium not found" error', async () => {
      chromeLauncherMock.launch.mockRejectedValueOnce(new Error('ENOENT'));
      const result = await caps.navigate('https://example.com/');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Chrome.*not found/i);
    });

    it('kills Chrome and surfaces an error when CDP connect fails', async () => {
      cdpMock.default.mockRejectedValueOnce(new Error('port in use'));
      const result = await caps.navigate('https://example.com/');
      expect(kill).toHaveBeenCalled();
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Failed to connect to Chrome.*port in use/);
    });
  });

  describe('screenshot()', () => {
    it('requests PNG by default with no quality and fullPage=false', async () => {
      await caps.navigate('https://example.com/');
      const result = await caps.screenshot();

      expect(cdp.Page.captureScreenshot).toHaveBeenCalledWith({
        format: 'png',
        quality: undefined,
        captureBeyondViewport: false,
      });
      expect(result.data).toBe('BASE64PNG');
      expect(result.format).toBe('png');
    });

    it('passes jpeg + quality + fullPage through to Page.captureScreenshot', async () => {
      await caps.navigate('https://example.com/');
      await caps.screenshot({ format: 'jpeg', quality: 42, fullPage: true });

      expect(cdp.Page.captureScreenshot).toHaveBeenLastCalledWith({
        format: 'jpeg',
        quality: 42,
        captureBeyondViewport: true,
      });
    });
  });

  describe('evaluate()', () => {
    it('maps CDP exceptionDetails to the result.error field', async () => {
      await caps.navigate('https://example.com/');
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: { value: null, type: 'undefined' },
        exceptionDetails: {
          text: 'boom',
          exception: { description: 'ReferenceError: x is not defined' },
        },
      });

      const result = await caps.evaluate('x');
      expect(result.type).toBe('error');
      expect(result.error).toMatch(/ReferenceError/);
    });

    it('returns value/type on a successful evaluation', async () => {
      await caps.navigate('https://example.com/');
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: { value: 42, type: 'number' },
      });

      const result = await caps.evaluate('21 + 21');
      expect(result).toEqual({ value: 42, type: 'number' });
    });
  });

  describe('click() / type() / getContent() — element-not-found', () => {
    beforeEach(async () => {
      await caps.navigate('https://example.com/');
    });

    it('click() returns success=false when the selector does not match', async () => {
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: { value: { found: false }, type: 'object' },
      });
      const result = await caps.click('#missing');
      expect(result).toEqual({
        success: false,
        error: 'Element not found: #missing',
      });
    });

    it('type() returns success=false when the selector does not match and never calls Input.insertText', async () => {
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: { value: { found: false }, type: 'object' },
      });
      const result = await caps.type('#missing', 'hello');
      expect(result.success).toBe(false);
      expect(cdp.Input.insertText).not.toHaveBeenCalled();
    });

    it('type() calls Input.insertText after successful focus', async () => {
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: { value: { found: true }, type: 'object' },
      });
      const result = await caps.type('#input', 'ptah');
      expect(result.success).toBe(true);
      expect(cdp.Input.insertText).toHaveBeenCalledWith({ text: 'ptah' });
    });

    it('getContent() returns html/text when the element exists', async () => {
      cdp.Runtime.evaluate.mockResolvedValueOnce({
        result: {
          value: { html: '<p>x</p>', text: 'x' },
          type: 'object',
        },
      });
      const result = await caps.getContent('p');
      expect(result.html).toBe('<p>x</p>');
      expect(result.text).toBe('x');
    });
  });

  describe('network capture', () => {
    it('returns an error when no session is active', async () => {
      const result = await caps.getNetworkRequests();
      expect(result.requests).toEqual([]);
      expect(result.error).toMatch(/No active browser session/);
    });

    it('records requests as Network.requestWillBeSent → responseReceived listeners fire', async () => {
      await caps.navigate('https://example.com/');
      expect(cdp.Network.requestListener).toBeDefined();
      expect(cdp.Network.responseListener).toBeDefined();

      cdp.Network.requestListener?.({
        requestId: '1',
        request: { url: 'https://example.com/a.js', method: 'GET' },
        type: 'Script',
      });
      cdp.Network.responseListener?.({
        requestId: '1',
        response: { status: 200, headers: { 'content-length': '42' } },
      });

      const { requests } = await caps.getNetworkRequests();
      expect(requests).toEqual([
        {
          url: 'https://example.com/a.js',
          method: 'GET',
          status: 200,
          type: 'Script',
          size: 42,
        },
      ]);
    });
  });

  describe('status()', () => {
    it('returns { connected: false } when no session is active', async () => {
      const result = await caps.status();
      expect(result).toEqual({ connected: false });
    });

    it('returns connected=true with url/title/viewport when a session exists', async () => {
      await caps.navigate('https://example.com/');
      const result = await caps.status();
      expect(result.connected).toBe(true);
      expect(result.url).toBe('https://example.com/');
      expect(result.title).toBe('Example');
      expect(result.viewport).toEqual({ width: 1920, height: 1080 });
      expect(result.headless).toBe(false);
    });
  });

  describe('recording', () => {
    it('startRecording() starts the CDP screencast and registers a frame listener', async () => {
      const result = await caps.startRecording({
        maxFrames: 10,
        frameDelay: 200,
      });
      expect(result.success).toBe(true);
      expect(cdp.Page.startScreencast).toHaveBeenCalledWith(
        expect.objectContaining({ format: 'jpeg' }),
      );
      expect(cdp.Page.screencastFrame).toHaveBeenCalledTimes(1);
    });

    it('startRecording() refuses when a recording is already in progress', async () => {
      await caps.startRecording();
      const second = await caps.startRecording();
      expect(second.success).toBe(false);
      expect(second.error).toMatch(/already in progress/i);
    });

    it('stopRecording() returns an error when nothing is being recorded', async () => {
      await caps.navigate('https://example.com/');
      const result = await caps.stopRecording();
      expect(result.error).toMatch(/no recording in progress/i);
    });

    it('stopRecording() stops the CDP screencast before assembling the GIF', async () => {
      await caps.startRecording();
      await caps.stopRecording();
      expect(cdp.Page.stopScreencast).toHaveBeenCalled();
    });

    it('stopRecording() still stops the CDP screencast when the page escaped', async () => {
      await caps.startRecording();
      cdp.Page.getFrameTree.mockResolvedValueOnce({
        frameTree: { frame: { url: 'data:text/html,escaped' } },
      });
      const result = await caps.stopRecording();
      expect(result.error).toMatch(/outside the workspace/);
      expect(result.filePath).toBe('');
      expect(cdp.Page.stopScreencast).toHaveBeenCalled();
    });
  });

  describe('workspace file guard', () => {
    let root: string;
    let outside: string;
    let insideUrl: string;
    let outsideUrl: string;

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-browser-root-'));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-browser-out-'));
      const insideFile = path.join(root, 'page.html');
      const outsideFile = path.join(outside, 'secret.html');
      fs.writeFileSync(insideFile, '<p>inside</p>');
      fs.writeFileSync(outsideFile, 'SECRET');
      insideUrl = pathToFileURL(insideFile).href;
      outsideUrl = pathToFileURL(outsideFile).href;
    });

    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    });

    it('omits --allow-file-access-from-files and --disable-web-security', async () => {
      await caps.navigate('https://example.com/');
      const launchArgs = chromeLauncherMock.launch.mock.calls[0][0] as {
        chromeFlags: string[];
      };
      expect(launchArgs.chromeFlags).not.toContain(
        '--allow-file-access-from-files',
      );
      expect(launchArgs.chromeFlags).not.toContain('--disable-web-security');
    });

    it('installs file: interception before the first navigation', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      expect(cdp.Fetch.enable).toHaveBeenCalledWith({
        patterns: expect.arrayContaining([
          { urlPattern: 'file:*', requestStage: 'Request' },
        ]),
      });
      const enableOrder = cdp.Fetch.enable.mock.invocationCallOrder[0];
      const navigateOrder = cdp.Page.navigate.mock.invocationCallOrder[0];
      expect(enableOrder).toBeLessThan(navigateOrder);
    });

    it('fulfills canonical bytes for an inside file and fails an outside file', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      expect(cdp.Fetch.listener).toBeDefined();

      await cdp.Fetch.listener?.({
        requestId: 'in',
        request: { url: insideUrl },
      });
      await cdp.Fetch.listener?.({
        requestId: 'out',
        request: { url: outsideUrl },
      });

      const insideFile = path.join(root, 'page.html');
      expect(cdp.Fetch.fulfillRequest).toHaveBeenCalledWith({
        requestId: 'in',
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/html; charset=utf-8' },
        ],
        body: fs.readFileSync(insideFile).toString('base64'),
      });
      expect(cdp.Fetch.continueRequest).not.toHaveBeenCalled();
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith({
        requestId: 'out',
        errorReason: 'BlockedByClient',
      });
    });

    it('watches frames on the tab connection and pages on the browser connection', async () => {
      await caps.navigate('https://example.com/');
      const autoAttach = {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      };
      expect(cdp.Target.setAutoAttach).toHaveBeenCalledWith(autoAttach);
      expect(browserCdp.Target.setAutoAttach).toHaveBeenCalledWith({
        ...autoAttach,
        filter: [{ type: 'page' }, { type: 'shared_worker' }],
      });
      // The browser connection must never hold the requests of other pages.
      expect(browserCdp.Fetch.enable).not.toHaveBeenCalled();
      expect(
        browserCdp.Target.setAutoAttach.mock.invocationCallOrder[0],
      ).toBeLessThan(cdp.Page.navigate.mock.invocationCallOrder[0]);
    });

    it('keeps a popup open and guards it against private hosts and files', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      await browserCdp.Target.listener?.({
        sessionId: 'popup',
        waitingForDebugger: true,
        targetInfo: { targetId: 'p', type: 'page', openerId: 'tab-1' },
      });
      expect(browserCdp.Target.closeTarget).not.toHaveBeenCalled();
      expect(browserCdp.Fetch.enable).toHaveBeenCalledWith(
        cdp.Fetch.enable.mock.calls[0][0],
        'popup',
      );
      expect(browserCdp.Fetch.enable.mock.invocationCallOrder[0]).toBeLessThan(
        browserCdp.Runtime.runIfWaitingForDebugger.mock.invocationCallOrder[0],
      );
      for (const url of ['http://169.254.169.254/', outsideUrl]) {
        await browserCdp.Fetch.listener?.(
          { requestId: url, request: { url }, resourceType: 'Document' },
          'popup',
        );
        expect(browserCdp.Fetch.failRequest).toHaveBeenCalledWith(
          { requestId: url, errorReason: 'BlockedByClient' },
          'popup',
        );
      }
      await browserCdp.Fetch.listener?.(
        {
          requestId: 'ok',
          request: { url: 'https://example.org/' },
          resourceType: 'Document',
        },
        'popup',
      );
      expect(browserCdp.Fetch.continueRequest).toHaveBeenCalledWith(
        { requestId: 'ok' },
        'popup',
      );
    });

    it.each([
      ['a tab of the user', true, {}],
      ["the agent's own tab", false, {}],
      ['a prerendered page', true, { openerId: 't', subtype: 'prerender' }],
    ])('lets %s go without a guard', async (_name, waiting, info) => {
      await caps.navigate('https://example.com/');
      browserCdp.Runtime.runIfWaitingForDebugger.mockRejectedValue(
        new Error('gone'),
      );
      await browserCdp.Target.listener?.({
        sessionId: 'user',
        waitingForDebugger: waiting,
        targetInfo: { targetId: 'u', type: 'page', ...info },
      });
      expect(browserCdp.Fetch.enable).not.toHaveBeenCalled();
      expect(browserCdp.Runtime.runIfWaitingForDebugger).toHaveBeenCalledTimes(
        waiting ? 1 : 0,
      );
      // Detaching ends the hold, also when the resume failed.
      expect(browserCdp.Target.detachFromTarget).toHaveBeenCalledWith({
        sessionId: 'user',
      });
      expect(browserCdp.Target.closeTarget).not.toHaveBeenCalled();
    });

    it('ends the session when the browser connection is lost', async () => {
      await caps.navigate('https://example.com/');
      const lost = browserCdp.on.mock.calls.find(
        ([event]) => event === 'disconnect',
      )?.[1];
      lost();
      await new Promise((resolve) => setImmediate(resolve));
      expect(caps.isConnected()).toBe(false);
      expect(kill).toHaveBeenCalledTimes(1);
      await caps.navigate('https://example.com/');
      expect(chromeLauncherMock.launch).toHaveBeenCalledTimes(2);
    });

    it('does not run without a browser connection', async () => {
      cdpMock.default.Version.mockResolvedValue({});
      const result = await caps.navigate('https://example.com/');
      expect(result.error).toMatch(/browser endpoint/);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(cdp.Page.navigate).not.toHaveBeenCalled();
    });

    it('resumes an attached worker or iframe with Runtime.runIfWaitingForDebugger', async () => {
      await caps.navigate('https://example.com/');
      await cdp.Target.listener?.({
        sessionId: 'worker-1',
        waitingForDebugger: true,
        targetInfo: { targetId: 'worker-target', type: 'worker' },
      });
      await cdp.Target.listener?.({
        sessionId: 'frame-1',
        waitingForDebugger: true,
        targetInfo: { targetId: 'frame-target', type: 'iframe' },
      });
      const fetchOrder = cdp.Fetch.enable.mock.invocationCallOrder;
      const resumeOrder =
        cdp.Runtime.runIfWaitingForDebugger.mock.invocationCallOrder;
      // The page session pauses the requests of a worker, so only the frame
      // session needs its own Fetch domain.
      expect(cdp.Fetch.enable).not.toHaveBeenCalledWith(
        expect.anything(),
        'worker-1',
      );
      expect(cdp.Target.setAutoAttach).toHaveBeenCalledWith(
        expect.objectContaining({ waitForDebuggerOnStart: true }),
        'worker-1',
      );
      expect(cdp.Runtime.runIfWaitingForDebugger).toHaveBeenCalledWith(
        {},
        'worker-1',
      );
      expect(cdp.Runtime.runIfWaitingForDebugger).toHaveBeenCalledWith(
        {},
        'frame-1',
      );
      expect(fetchOrder[fetchOrder.length - 1]).toBeLessThan(resumeOrder[1]);
      expect(cdp.Target.closeTarget).not.toHaveBeenCalled();
    });

    it('omits url, title, and network entries when the page scheme is refused', async () => {
      await caps.navigate('https://example.com/');
      cdp.Network.requestListener?.({
        requestId: '1',
        request: { url: 'https://example.com/a.js', method: 'GET' },
        type: 'Script',
      });
      cdp.Network.responseListener?.({
        requestId: '1',
        response: { status: 200, headers: { 'content-length': '4' } },
      });
      cdp.Page.getFrameTree.mockResolvedValue({
        frameTree: { frame: { url: 'data:text/html,hi' } },
      });
      const pageStatus = await caps.status();
      expect(pageStatus.connected).toBe(true);
      expect(pageStatus.url).toBeUndefined();
      expect(pageStatus.title).toBeUndefined();
      expect(pageStatus.viewport).toEqual({ width: 1920, height: 1080 });
      const { requests, error } = await caps.getNetworkRequests();
      expect(requests).toEqual([]);
      expect(error).toBeUndefined();
    });

    it('withholds a data: or javascript: follow-on and blanks the page', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      cdp.Page.navigate.mockClear();
      cdp.Page.getFrameTree.mockResolvedValue({
        frameTree: { frame: { url: 'data:text/html,hi' } },
      });
      const dataShot = await caps.screenshot();
      expect(dataShot.data).toBe('');
      expect(dataShot.error).toMatch(/outside the workspace/);
      expect(cdp.Page.captureScreenshot).not.toHaveBeenCalled();
      expect(cdp.Page.navigate).toHaveBeenCalledWith({ url: 'about:blank' });

      cdp.Page.getFrameTree.mockResolvedValue({
        frameTree: { frame: { url: 'javascript:alert(1)' } },
      });
      const scriptShot = await caps.screenshot();
      expect(scriptShot.data).toBe('');
      expect(cdp.Page.captureScreenshot).not.toHaveBeenCalled();
    });

    it('answers a paused file request on the child session that sent it', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      await cdp.Fetch.listener?.(
        { requestId: 'child-in', request: { url: insideUrl } },
        'child-session-1',
      );
      expect(cdp.Fetch.fulfillRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'child-in' }),
        'child-session-1',
      );
      await cdp.Fetch.listener?.(
        { requestId: 'child-out', request: { url: outsideUrl } },
        'child-session-1',
      );
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith(
        { requestId: 'child-out', errorReason: 'BlockedByClient' },
        'child-session-1',
      );
    });

    it('keeps roots configured while the browser session is starting', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      chromeLauncherMock.launch.mockImplementationOnce(async () => {
        caps.configureSession({ workspaceRoots: [outside] });
        return { port: 9222, kill };
      });
      await caps.navigate('https://example.com/');
      expect(chromeLauncherMock.launch).toHaveBeenCalledTimes(1);
      await cdp.Fetch.listener?.({
        requestId: 'moved',
        request: { url: outsideUrl },
      });
      const outsideFile = path.join(outside, 'secret.html');
      expect(cdp.Fetch.fulfillRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'moved',
          body: fs.readFileSync(outsideFile).toString('base64'),
        }),
      );
      await cdp.Fetch.listener?.({
        requestId: 'old',
        request: { url: insideUrl },
      });
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith({
        requestId: 'old',
        errorReason: 'BlockedByClient',
      });
    });

    it('does not open the page when the file guard cannot be installed', async () => {
      cdp.Fetch.enable.mockRejectedValueOnce(new Error('no fetch'));
      const result = await caps.navigate('https://example.com/');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/file-access guard/i);
      expect(cdp.Page.navigate).not.toHaveBeenCalled();
      expect(kill).toHaveBeenCalled();
    });

    it('withholds screenshot and evaluate when the current page is an outside file', async () => {
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      cdp.Page.getFrameTree.mockResolvedValue({
        frameTree: { frame: { url: outsideUrl } },
      });

      const shot = await caps.screenshot();
      expect(shot.data).toBe('');
      expect(shot.error).toMatch(/outside the workspace/);
      expect(shot.error).not.toContain('SECRET');
      expect(shot.error).not.toContain(outsideUrl);
      expect(cdp.Page.captureScreenshot).not.toHaveBeenCalled();

      const evaluated = await caps.evaluate('document.body.innerText');
      expect(evaluated.type).toBe('error');
      expect(evaluated.error).toMatch(/outside the workspace/);
      expect(evaluated.error).not.toContain('SECRET');
    });

    it('starts a new session when workspace roots change and keeps it when they do not', async () => {
      await caps.navigate('https://example.com/');
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/');
      caps.configureSession({ workspaceRoots: [root] });
      await caps.navigate('https://example.com/again');
      expect(chromeLauncherMock.launch).toHaveBeenCalledTimes(2);
    });
  });

  describe('network guard (sandbox mode)', () => {
    const pause = (
      url: string,
      resourceType = 'Document',
      sessionId?: string,
    ): Promise<void> | void =>
      cdp.Fetch.listener?.(
        { requestId: url, request: { url }, resourceType },
        sessionId,
      );
    const expectFailed = (url: string): void => {
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith({
        requestId: url,
        errorReason: 'BlockedByClient',
      });
      expect(cdp.Fetch.continueRequest).not.toHaveBeenCalledWith({
        requestId: url,
      });
    };
    const expectContinued = (url: string): void => {
      expect(cdp.Fetch.continueRequest).toHaveBeenCalledWith({
        requestId: url,
      });
      expect(cdp.Fetch.failRequest).not.toHaveBeenCalled();
    };

    it('pauses every request of every resource type', async () => {
      await caps.navigate('https://example.com/');
      expect(cdp.Fetch.enable.mock.calls[0][0]).toEqual({
        patterns: [
          { urlPattern: 'file:*', requestStage: 'Request' },
          { urlPattern: '*', requestStage: 'Request' },
        ],
      });
    });

    it('fails a subresource on a name with a loopback or LAN address', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockImplementation(async (host: string) => [
        {
          address: host === 'loop.example' ? '127.0.0.1' : '192.168.1.20',
          family: 4,
        },
      ]);
      for (const [url, type] of [
        ['https://loop.example/app.js', 'Script'],
        ['https://lan.example/pixel.png', 'Image'],
        ['https://lan.example/api', 'XHR'],
      ]) {
        await pause(url, type);
        expectFailed(url);
      }
      expect(cdp.Fetch.continueRequest).not.toHaveBeenCalled();
    });

    it('continues a subresource on a public name', async () => {
      await caps.navigate('https://example.com/');
      await pause('https://cdn.example.org/lib.js', 'Script');
      expectContinued('https://cdn.example.org/lib.js');
    });

    it('applies allowLocalhost to subresources, also when it changes', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
      await pause('https://dev.example/a.js', 'Script');
      expectFailed('https://dev.example/a.js');
      caps.configureSession({ allowLocalhost: true });
      await pause('https://dev.example/b.js', 'Script');
      expect(cdp.Fetch.continueRequest).toHaveBeenCalledWith({
        requestId: 'https://dev.example/b.js',
      });
      caps.configureSession({ allowLocalhost: false });
      await pause('https://dev.example/c.js', 'Script');
      expectFailed('https://dev.example/c.js');
      expect(
        dnsLookup.mock.calls.filter(([host]) => host === 'dev.example'),
      ).toHaveLength(1);
    });

    it('fails a redirect step to a name with a private address', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockImplementation(async (host: string) => [
        {
          address: host === 'inner.example' ? '10.0.0.9' : '93.184.216.34',
          family: 4,
        },
      ]);
      // Chrome pauses each step of a redirect as a new request.
      await pause('https://outer.example/img', 'Image');
      expectContinued('https://outer.example/img');
      await pause('https://inner.example/img', 'Image');
      expectFailed('https://inner.example/img');
    });

    it('fails a subresource of a popup on a name with a private address', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockResolvedValue([{ address: '10.0.0.9', family: 4 }]);
      await browserCdp.Fetch.listener?.(
        {
          requestId: 'r1',
          request: { url: 'https://popup.example/x.js' },
          resourceType: 'Script',
        },
        'popup-1',
      );
      expect(browserCdp.Fetch.failRequest).toHaveBeenCalledWith(
        { requestId: 'r1', errorReason: 'BlockedByClient' },
        'popup-1',
      );
      expect(browserCdp.Fetch.continueRequest).not.toHaveBeenCalled();
    });

    it('guards a shared worker on the browser connection', async () => {
      await caps.navigate('https://example.com/');
      await browserCdp.Target.listener?.({
        sessionId: 'shared-1',
        waitingForDebugger: true,
        targetInfo: { targetId: 'sw-target', type: 'shared_worker' },
      });
      expect(browserCdp.Fetch.enable).toHaveBeenCalledWith(
        cdp.Fetch.enable.mock.calls[0][0],
        'shared-1',
      );
      expect(browserCdp.Runtime.runIfWaitingForDebugger).toHaveBeenCalledWith(
        {},
        'shared-1',
      );
      expect(browserCdp.Target.detachFromTarget).not.toHaveBeenCalled();
      dnsLookup.mockResolvedValue([{ address: '10.0.0.9', family: 4 }]);
      await browserCdp.Fetch.listener?.(
        {
          requestId: 'r2',
          request: { url: 'https://shared.example/x' },
          resourceType: 'Fetch',
        },
        'shared-1',
      );
      expect(browserCdp.Fetch.failRequest).toHaveBeenCalledWith(
        { requestId: 'r2', errorReason: 'BlockedByClient' },
        'shared-1',
      );
    });

    it('fails a request of a worker on a name with a private address', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockResolvedValue([{ address: '172.16.0.4', family: 4 }]);
      await pause('https://worker.example/data', 'Fetch', 'worker-1');
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith(
        {
          requestId: 'https://worker.example/data',
          errorReason: 'BlockedByClient',
        },
        'worker-1',
      );
    });

    it('fails a subresource when the lookup fails or times out', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockRejectedValueOnce(
        Object.assign(new Error('again'), { code: 'EAI_AGAIN' }),
      );
      await pause('https://down.example/a.css', 'Stylesheet');
      expectFailed('https://down.example/a.css');
      jest.useFakeTimers();
      try {
        dnsLookup.mockReturnValueOnce(new Promise(() => undefined));
        const held = pause('https://hang.example/a.css', 'Stylesheet');
        await jest.advanceTimersByTimeAsync(5_000);
        await held;
        expectFailed('https://hang.example/a.css');
      } finally {
        jest.useRealTimers();
      }
    });

    it('looks up a host once for many requests', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockClear();
      const urls = Array.from(
        { length: 200 },
        (_, index) => `https://assets.example/${index}.png`,
      );
      await Promise.all(urls.map((url) => pause(url, 'Image')));
      expect(cdp.Fetch.continueRequest).toHaveBeenCalledTimes(200);
      expect(dnsLookup).toHaveBeenCalledTimes(1);
    });

    it('fails a redirect to the metadata address', async () => {
      await caps.navigate('https://example.com/');
      await pause('http://169.254.169.254/latest/meta-data/');
      expectFailed('http://169.254.169.254/latest/meta-data/');
    });

    it('fails a document on a public name with a private address', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockResolvedValue([{ address: '10.1.2.3', family: 4 }]);
      await pause('https://rebind.example.com/');
      expectFailed('https://rebind.example.com/');
    });

    it('continues a public document', async () => {
      await caps.navigate('https://example.com/');
      await pause('https://example.org/');
      expectContinued('https://example.org/');
    });

    it('continues a request that only looks private', async () => {
      await caps.navigate('https://example.com/');
      await pause('https://172.67.1.1/app.js', 'Script');
      expectContinued('https://172.67.1.1/app.js');
    });

    it('continues a document without a network host', async () => {
      await caps.navigate('https://example.com/');
      await pause('blob:https://example.com/1');
      expectContinued('blob:https://example.com/1');
    });

    it('fails a fetch() to a private address, also in an attached frame', async () => {
      await caps.navigate('https://example.com/');
      await pause('http://10.0.0.5/api', 'Fetch');
      expectFailed('http://10.0.0.5/api');
      await pause('http://[::1]/api', 'Fetch', 'frame-1');
      expect(cdp.Fetch.failRequest).toHaveBeenLastCalledWith(
        { requestId: 'http://[::1]/api', errorReason: 'BlockedByClient' },
        'frame-1',
      );
    });

    it('with allowLocalhost, continues localhost but still fails metadata', async () => {
      caps.configureSession({ allowLocalhost: true });
      await caps.navigate('https://example.com/');
      await pause('http://localhost:4200/', 'Fetch');
      expectContinued('http://localhost:4200/');
      await pause('http://169.254.169.254/', 'Fetch');
      expectFailed('http://169.254.169.254/');
    });

    it('fails closed on a DNS error and on a URL that cannot be parsed', async () => {
      await caps.navigate('https://example.com/');
      dnsLookup.mockRejectedValue(
        Object.assign(new Error('again'), { code: 'EAI_AGAIN' }),
      );
      await pause('https://example.org/');
      expectFailed('https://example.org/');
      await pause('http://');
      expectFailed('http://');
    });
  });

  /**
   * Page.navigate that opens `url` in the top frame. Each entry of `requests`
   * is a document request that Chrome pauses on the way. The load event never
   * fires, so a result proves that navigate() did not wait for it.
   */
  function primeNavigation(
    requests: Array<{ url: string; frameId: string }>,
    loads = false,
  ): void {
    cdp.Page.loadEventFired.mockImplementation(() =>
      loads ? Promise.resolve() : new Promise(() => undefined),
    );
    cdp.Page.navigate.mockImplementation(async ({ url }: { url: string }) => {
      if (url !== 'about:blank') {
        for (const { url: requested, frameId } of requests) {
          await cdp.Fetch.listener?.({
            requestId: requested,
            frameId,
            request: { url: requested },
            resourceType: 'Document',
          });
        }
      }
      return { frameId: 'top' };
    });
  }

  const PRIVATE_REASON =
    /^Blocked: 10\.0\.0\.5 is a local or private network address/;

  describe('navigate() to a blocked document (sandbox mode)', () => {
    it('reports no refusal when Chrome cancels an allowed document', async () => {
      primeNavigation(
        [{ url: 'https://example.com/go', frameId: 'top' }],
        true,
      );
      cdp.Fetch.continueRequest.mockRejectedValueOnce(
        new Error('Invalid InterceptionId.'),
      );
      const result = await caps.navigate('https://example.com/go');
      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();
      expect(cdp.Fetch.failRequest).toHaveBeenCalledWith({
        requestId: 'https://example.com/go',
        errorReason: 'BlockedByClient',
      });
    });

    it.each([true, false])(
      'reports the private host without the URL (waitForLoad=%s)',
      async (waitForLoad) => {
        primeNavigation([
          { url: 'https://example.com/go', frameId: 'top' },
          { url: 'http://10.0.0.5/admin?token=SECRET', frameId: 'top' },
        ]);
        const result = await caps.navigate(
          'https://example.com/go?token=SECRET',
          waitForLoad,
        );
        expect(result).toEqual({
          success: false,
          url: '',
          title: '',
          error: expect.stringMatching(PRIVATE_REASON),
        });
        expect(JSON.stringify(result)).not.toContain('SECRET');
        expect(cdp.Page.navigate).toHaveBeenLastCalledWith({
          url: 'about:blank',
        });
      },
    );

    it('reports a script navigation that is blocked after the commit', async () => {
      primeNavigation([]);
      const navigation = caps.navigate('https://example.com/');
      while (cdp.Page.navigate.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      await cdp.Fetch.listener?.({
        requestId: 'script',
        frameId: 'top',
        request: { url: 'http://169.254.169.254/?q=SECRET' },
        resourceType: 'Document',
      });
      const { error } = await navigation;
      expect(error).toMatch(/cloud metadata address/);
      expect(error).not.toContain('SECRET');
    });

    it('gives the reason once to the next tool after a blocked click', async () => {
      primeNavigation([], true);
      await caps.navigate('https://example.com/');
      await cdp.Fetch.listener?.({
        requestId: 'click',
        frameId: 'top',
        request: { url: 'http://10.0.0.5/?q=SECRET' },
        resourceType: 'Document',
      });
      cdp.Page.getFrameTree.mockResolvedValue({
        frameTree: { frame: { url: 'chrome-error://chromewebdata/' } },
      });
      const shot = await caps.screenshot();
      expect(shot.data).toBe('');
      expect(shot.error).toMatch(PRIVATE_REASON);
      expect(shot.error).not.toContain('SECRET');
      expect((await caps.screenshot()).error).toMatch(/outside the workspace/);
    });

    it('succeeds when only an embedded frame is blocked', async () => {
      primeNavigation([{ url: 'http://10.0.0.5/', frameId: 'child' }], true);
      const result = await caps.navigate('https://example.com/');
      expect(result.success).toBe(true);
      expect(cdp.Fetch.failRequest).toHaveBeenCalledTimes(1);
    });

    it('does not keep the reason for the next navigation', async () => {
      primeNavigation([{ url: 'http://10.0.0.5/', frameId: 'top' }]);
      await caps.navigate('https://example.com/');
      primeNavigation([], true);
      expect((await caps.navigate('https://example.com/')).success).toBe(true);
    });
  });

  describe('profile mode', () => {
    const IDENTITY_PAGE = 'https://example.com/';
    let base: string;
    let chromeProcess: EventEmitter;
    /** kill() calls at the first exit: 0 when Chrome exited by itself. */
    let killsBeforeExit: number;
    let allowDocumentRequest: jest.Mock;

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-caps-profile-'));
      allowDocumentRequest = jest.fn().mockReturnValue(true);
      chromeProcess = new EventEmitter();
      killsBeforeExit = -1;
      const exit = (): void => {
        chromeProcess.emit('exit');
      };
      kill.mockImplementation(async () => exit());
      chromeLauncherMock.launch.mockImplementation(async () => ({
        port: 9222,
        kill,
        process: chromeProcess,
      }));
      browserCdp.Browser.close.mockImplementation(async () => exit());
      chromeProcess.once('exit', () => {
        killsBeforeExit = kill.mock.calls.length;
      });
    });

    afterEach(async () => {
      await caps.dispose();
      jest.useRealTimers();
      fs.rmSync(base, { recursive: true, force: true });
    });

    function profile(
      overrides: Partial<BrowserProfileLaunch> = {},
    ): BrowserProfileLaunch {
      return {
        id: 'work',
        userDataDir: path.join(base, 'work'),
        allowDownloads: false,
        allowDocumentRequest,
        ...overrides,
      };
    }

    async function start(
      overrides: Partial<BrowserProfileLaunch> = {},
    ): Promise<void> {
      caps.configureSession({ profile: profile(overrides) });
      const result = await caps.navigate(IDENTITY_PAGE);
      expect(result.error).toBeUndefined();
    }

    const launches = (): number => chromeLauncherMock.launch.mock.calls.length;

    it('does not attach shared workers on the browser connection', async () => {
      await start();
      expect(browserCdp.Target.setAutoAttach).toHaveBeenCalledWith(
        expect.objectContaining({ filter: [{ type: 'page' }] }),
      );
    });

    it('launches the profile without the launcher defaults or sandbox flags', async () => {
      await start();
      const args = chromeLauncherMock.launch.mock.calls[0][0] as {
        chromeFlags: string[];
      };
      expect(args).toEqual({
        userDataDir: path.join(base, 'work'),
        ignoreDefaultFlags: true,
        chromeFlags: expect.arrayContaining([
          '--disable-sync',
          '--window-size=1920,1080',
        ]),
        port: 0,
      });
      expect(args.chromeFlags).not.toContain('--disable-extensions');
      expect(caps.activeProfileId()).toBe('work');
    });

    it('drives its own tab, never the first target', async () => {
      await start();
      expect(cdpMock.default.New).toHaveBeenCalledWith({
        port: 9222,
        url: 'about:blank',
      });
      expect(cdpMock.default.mock.calls).toEqual([
        [{ port: 9222, target: 'agent-tab' }],
        [{ port: 9222, target: 'ws://127.0.0.1:9222/b' }],
      ]);
    });

    it('closes the browser when no tab can be opened for the agent', async () => {
      cdpMock.default.New.mockResolvedValue({});
      caps.configureSession({ profile: profile() });
      const result = await caps.navigate(IDENTITY_PAGE);
      expect(result.error).toMatch(/did not open a tab/);
      expect(cdpMock.default).toHaveBeenCalledTimes(1);
      expect(cdpMock.default).toHaveBeenCalledWith({
        port: 9222,
        target: 'ws://127.0.0.1:9222/b',
      });
      expect(killsBeforeExit).toBe(0);
      expect(caps.activeProfileId()).toBeUndefined();
    });

    (process.platform === 'win32' ? it.skip : it)(
      'reports a profile that is open elsewhere and launches nothing',
      async () => {
        fs.mkdirSync(path.join(base, 'work'));
        fs.symlinkSync('other-host-12', path.join(base, 'work/SingletonLock'));
        caps.configureSession({ profile: profile() });
        const result = await caps.navigate(IDENTITY_PAGE);
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/^Browser profile "work" is already open/);
        expect(chromeLauncherMock.launch).not.toHaveBeenCalled();
      },
    );

    describe('mode changes', () => {
      it('restarts for each change of the profile, not for new callbacks', async () => {
        await start();
        await start({ allowDocumentRequest: () => true });
        expect(launches()).toBe(1);
        await start({ id: 'other' });
        await start({ id: 'other', userDataDir: path.join(base, 'b') });
        await start({ id: 'other', chromePath: '/opt/chrome' });
        await start({ allowDownloads: true, downloadDir: base });
        expect(launches()).toBe(5);
        expect(browserCdp.Browser.close).toHaveBeenCalledTimes(4);
      });

      it('changes between sandbox and profile in both directions', async () => {
        await caps.navigate(IDENTITY_PAGE);
        await start();
        expect(launches()).toBe(2);
        expect((await caps.status()).profile).toBe('work');
        caps.configureSession({ profile: undefined });
        await caps.navigate(IDENTITY_PAGE);
        expect(launches()).toBe(3);
        expect((await caps.status()).profile).toBeUndefined();
        expect(chromeLauncherMock.launch.mock.calls[2][0]).not.toHaveProperty(
          'userDataDir',
        );
      });

      it('keeps the profile after a close and when the key is absent', async () => {
        await start();
        await caps.close();
        caps.configureSession({ headless: true });
        await caps.navigate(IDENTITY_PAGE);
        expect(chromeLauncherMock.launch.mock.calls[1][0]).toHaveProperty(
          'userDataDir',
          path.join(base, 'work'),
        );
      });

      it('uses the profile that the host set during the launch', async () => {
        chromeLauncherMock.launch.mockImplementationOnce(async () => {
          caps.configureSession({ profile: profile({ id: 'late' }) });
          return { port: 9222, kill, process: chromeProcess };
        });
        await start();
        expect(launches()).toBe(2);
        expect(caps.activeProfileId()).toBe('late');
      });

      it('close() during the launch also closes that browser', async () => {
        let finishLaunch: () => void = () => undefined;
        const launching = new Promise<void>((resolve) => {
          chromeLauncherMock.launch.mockImplementationOnce(
            () =>
              new Promise((launched) => {
                finishLaunch = () =>
                  launched({ port: 9222, kill, process: chromeProcess });
                resolve();
              }),
          );
        });
        caps.configureSession({ profile: profile() });
        const navigation = caps.navigate(IDENTITY_PAGE);
        await launching;
        const closing = caps.close();
        finishLaunch();
        await closing;
        expect((await navigation).error).toMatch(
          /closed while it was starting/,
        );
        expect(browserCdp.Browser.close).toHaveBeenCalledTimes(1);
        expect(cdp.Page.navigate).not.toHaveBeenCalled();
        expect(caps.isConnected()).toBe(false);
      });
    });

    describe('document guard', () => {
      const pause = (
        url: string,
        resourceType = 'Document',
        sessionId?: string,
      ): Promise<void> | void =>
        cdp.Fetch.listener?.(
          { requestId: 'r', request: { url }, resourceType },
          sessionId,
        );
      const FAILED = { requestId: 'r', errorReason: 'BlockedByClient' };

      it('is active before the first navigation, service workers bypassed', async () => {
        await start();
        const navigated = cdp.Page.navigate.mock.invocationCallOrder[0];
        expect(cdp.Fetch.enable.mock.invocationCallOrder[0]).toBeLessThan(
          navigated,
        );
        expect(cdp.Network.setBypassServiceWorker).toHaveBeenCalledWith({
          bypass: true,
        });
      });

      it('continues an allowed document', async () => {
        await start();
        await pause('https://ok.example/');
        expect(allowDocumentRequest).toHaveBeenCalledWith(
          'https://ok.example/',
          { popup: false },
        );
        expect(cdp.Fetch.continueRequest).toHaveBeenCalledWith({
          requestId: 'r',
        });
        expect(cdp.Fetch.failRequest).not.toHaveBeenCalled();
      });

      it.each<[string, () => unknown]>([
        ['false', () => false],
        ['a promise of false', async () => false],
        [
          'a throw',
          () => {
            throw new Error('policy');
          },
        ],
        ['a rejection', () => Promise.reject(new Error('policy'))],
        ['a truthy value', () => 'yes'],
      ])('blocks the document on %s', async (_name, decide) => {
        await start();
        allowDocumentRequest.mockImplementation(decide);
        await pause('https://no.example/');
        expect(cdp.Fetch.failRequest).toHaveBeenCalledWith(FAILED);
        expect(cdp.Fetch.continueRequest).not.toHaveBeenCalled();
      });

      it('awaits an asynchronous decision', async () => {
        await start();
        allowDocumentRequest.mockResolvedValue(true);
        await pause('https://ok.example/');
        expect(cdp.Fetch.continueRequest).toHaveBeenCalledTimes(1);
      });

      it('refuses a private host before it asks the policy', async () => {
        await start();
        await pause('http://192.168.1.1/');
        expect(cdp.Fetch.failRequest).toHaveBeenCalledWith(FAILED);
        expect(allowDocumentRequest).not.toHaveBeenCalled();
      });

      it('does not ask the policy about a subresource', async () => {
        await start();
        await pause('https://172.67.1.1/a.js', 'Script');
        expect(cdp.Fetch.continueRequest).toHaveBeenCalledTimes(1);
        expect(allowDocumentRequest).not.toHaveBeenCalled();
      });

      it('uses the newest policy callback of the same profile', async () => {
        await start();
        caps.configureSession({
          profile: profile({ allowDocumentRequest: () => false }),
        });
        await pause('https://ok.example/');
        expect(cdp.Fetch.failRequest).toHaveBeenCalledWith(FAILED);
      });

      it('checks an embedded frame as part of the tab, not as a popup', async () => {
        await start();
        await cdp.Target.listener?.({
          sessionId: 'frame-1',
          waitingForDebugger: true,
          targetInfo: { targetId: 'f', type: 'iframe' },
        });
        await pause('https://embed.example/', 'Document', 'frame-1');
        expect(allowDocumentRequest).toHaveBeenCalledWith(
          'https://embed.example/',
          { popup: false },
        );
        expect(cdp.Fetch.continueRequest).toHaveBeenCalledWith(
          { requestId: 'r' },
          'frame-1',
        );
      });

      it('keeps the requests of an embedded frame out of the network log', async () => {
        await start();
        const listener = cdp.Network.requestWillBeSent.mock.calls[0][0];
        const response = cdp.Network.responseReceived.mock.calls[0][0];
        listener(
          {
            requestId: '1',
            request: { url: 'https://x.example/', method: 'GET' },
          },
          'frame-1',
        );
        response({ requestId: '1', response: { status: 200 } }, 'frame-1');
        expect((await caps.getNetworkRequests()).requests).toEqual([]);
      });
    });

    describe('navigate() to a blocked document', () => {
      const go = (): ReturnType<typeof caps.navigate> => {
        caps.configureSession({ profile: profile() });
        return caps.navigate('https://example.com/?token=SECRET');
      };

      it('reports an origin that the policy refused, at once', async () => {
        allowDocumentRequest.mockImplementation(
          (url: string) => new URL(url).hostname === 'example.com',
        );
        primeNavigation([
          { url: 'https://example.com/?token=SECRET', frameId: 'top' },
          { url: 'https://other.example/?token=SECRET', frameId: 'top' },
        ]);
        expect(await go()).toEqual({
          success: false,
          url: '',
          title: '',
          error: 'Blocked by browser policy: origin-not-listed',
        });
      });

      it('reports a private host with the network reason', async () => {
        primeNavigation([
          { url: 'http://10.0.0.5/?token=SECRET', frameId: 'top' },
        ]);
        const { error } = await go();
        expect(error).toMatch(PRIVATE_REASON);
        expect(error).not.toContain('SECRET');
      });

      it('reports a policy that fails, without its error text', async () => {
        allowDocumentRequest.mockRejectedValue(new Error('SECRET'));
        primeNavigation([{ url: 'https://example.com/', frameId: 'top' }]);
        const { error } = await go();
        expect(error).toMatch(
          /^Blocked by browser policy: request-check-failed/,
        );
        expect(error).not.toContain('SECRET');
      });

      it('succeeds when only an embedded frame is refused', async () => {
        allowDocumentRequest.mockReturnValue(false);
        primeNavigation(
          [{ url: 'https://ads.example/', frameId: 'child' }],
          true,
        );
        expect((await go()).success).toBe(true);
      });
    });

    describe('popups', () => {
      const attachPopup = (
        sessionId = 'popup-1',
        parentSessionId?: string,
      ): Promise<void> | void =>
        browserCdp.Target.listener?.(
          {
            sessionId,
            waitingForDebugger: true,
            targetInfo: { targetId: 'p', type: 'page', openerId: 'agent-tab' },
          },
          parentSessionId,
        );

      it('stay open, and are guarded before they resume', async () => {
        await start();
        await attachPopup();
        expect(browserCdp.Target.closeTarget).not.toHaveBeenCalled();
        const guardCall = browserCdp.Fetch.enable.mock.calls.findIndex(
          (call) => call[1] === 'popup-1',
        );
        expect(browserCdp.Fetch.enable.mock.calls[guardCall][0]).toEqual(
          cdp.Fetch.enable.mock.calls[0][0],
        );
        expect(
          browserCdp.Fetch.enable.mock.invocationCallOrder[guardCall],
        ).toBeLessThan(
          browserCdp.Runtime.runIfWaitingForDebugger.mock
            .invocationCallOrder[0],
        );
        expect(browserCdp.Target.setAutoAttach).toHaveBeenLastCalledWith(
          { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
          'popup-1',
        );
      });

      it('report popup: true for their documents and for nested frames', async () => {
        await start();
        await attachPopup();
        await browserCdp.Target.listener?.(
          {
            sessionId: 'nested',
            waitingForDebugger: true,
            targetInfo: { targetId: 'n', type: 'iframe' },
          },
          'popup-1',
        );
        for (const sessionId of ['popup-1', 'nested']) {
          allowDocumentRequest.mockClear();
          await browserCdp.Fetch.listener?.(
            {
              requestId: 'r',
              request: { url: 'https://login.example/' },
              resourceType: 'Document',
            },
            sessionId,
          );
          expect(allowDocumentRequest).toHaveBeenCalledWith(
            'https://login.example/',
            { popup: true },
          );
        }
      });

      it('are closed when the guard cannot be enabled', async () => {
        await start();
        browserCdp.Fetch.enable.mockRejectedValueOnce(new Error('gone'));
        await attachPopup();
        expect(browserCdp.Target.closeTarget).toHaveBeenCalledWith({
          targetId: 'p',
        });
        expect(
          browserCdp.Runtime.runIfWaitingForDebugger,
        ).not.toHaveBeenCalled();
      });
    });

    it('reports top frame navigations of the tab and of popups', async () => {
      const onFrameNavigated = jest.fn();
      await start({ onFrameNavigated });
      const fire = cdp.Page.frameNavigated.mock.calls[0][0];
      await browserCdp.Target.listener?.({
        sessionId: 'popup-1',
        waitingForDebugger: true,
        targetInfo: { targetId: 'p', type: 'page', openerId: 'agent-tab' },
      });
      fire({ frame: { url: 'https://a.example/' } });
      fire({ frame: { url: 'https://sub.example/', parentId: 'top' } });
      browserCdp.Page.frameNavigated.mock.calls[0][0](
        { frame: { url: 'https://b.example/' } },
        'popup-1',
      );
      fire({ frame: { url: 'https://c.example/' } }, 'frame-9');
      expect(onFrameNavigated.mock.calls).toEqual([
        ['https://a.example/', { popup: false }],
        ['https://b.example/', { popup: true }],
      ]);
      onFrameNavigated.mockImplementation(() => {
        throw new Error('audit');
      });
      expect(() =>
        fire({ frame: { url: 'https://a.example/' } }),
      ).not.toThrow();
    });

    describe('downloads', () => {
      it('are denied by default', async () => {
        await start();
        expect(cdp.Browser.setDownloadBehavior).toHaveBeenCalledWith({
          behavior: 'deny',
        });
      });

      it('go to the host folder when they are allowed', async () => {
        await start({ allowDownloads: true, downloadDir: base });
        expect(cdp.Browser.setDownloadBehavior).toHaveBeenCalledWith({
          behavior: 'allow',
          downloadPath: base,
        });
      });

      it('close the browser when the policy cannot be applied', async () => {
        cdp.Browser.setDownloadBehavior.mockRejectedValue(new Error('no'));
        caps.configureSession({ profile: profile() });
        const result = await caps.navigate(IDENTITY_PAGE);
        expect(result.error).toMatch(/download policy could not be applied/);
        expect(cdp.Page.navigate).not.toHaveBeenCalled();
        expect(browserCdp.Browser.close).toHaveBeenCalled();
        expect(caps.isConnected()).toBe(false);
      });

      it('need a folder when they are allowed', async () => {
        caps.configureSession({ profile: profile({ allowDownloads: true }) });
        const result = await caps.navigate(IDENTITY_PAGE);
        expect(result.error).toMatch(/no download folder/);
        expect(cdp.Page.navigate).not.toHaveBeenCalled();
      });
    });

    describe('holdPage()', () => {
      const PAGE = 'https://example.com/';
      const context = (uniqueId: string, frameId = 'top', isDefault = true) =>
        cdp.Runtime.executionContextCreated.mock.calls[0][0]({
          context: { uniqueId, auxData: { isDefault, frameId } },
        });

      beforeEach(async () => {
        await start();
        cdp.Page.getFrameTree.mockResolvedValue({
          frameTree: { frame: { id: 'top', url: PAGE } },
        });
        cdp.Runtime.evaluate.mockResolvedValue({
          result: { value: PAGE, type: 'string' },
        });
      });

      it('ties scripts to the document that it read, until the release', async () => {
        context('doc-1');
        context('frame-1', 'child');
        context('isolated-1', 'top', false);
        await expect(caps.holdPage()).resolves.toBe(PAGE);
        // The page navigates after the check.
        context('doc-2');
        await caps.evaluate('1');
        expect(cdp.Runtime.evaluate).toHaveBeenLastCalledWith(
          expect.objectContaining({
            expression: '1',
            uniqueContextId: 'doc-1',
          }),
        );
        caps.releasePage();
        await caps.evaluate('2');
        expect(cdp.Runtime.evaluate.mock.lastCall[0]).not.toHaveProperty(
          'uniqueContextId',
        );
      });

      it('reports a held document that is gone', async () => {
        context('doc-1');
        await caps.holdPage();
        cdp.Runtime.evaluate.mockRejectedValue(
          new Error('uniqueContextId not found'),
        );
        await expect(caps.evaluate('1')).resolves.toMatchObject({
          type: 'error',
          error: expect.stringContaining('The page changed'),
        });
      });

      it('gives undefined when no document can be held', async () => {
        await expect(caps.holdPage()).resolves.toBeUndefined();
        context('doc-1');
        cdp.Runtime.executionContextsCleared.mock.calls[0][0]({});
        await expect(caps.holdPage()).resolves.toBeUndefined();
        context('doc-2');
        cdp.Runtime.evaluate.mockRejectedValue(new Error('gone'));
        await expect(caps.holdPage()).resolves.toBeUndefined();
      });
    });

    it('closes the debug port of the profile to a sandbox browser while it runs', async () => {
      const url = 'http://127.0.0.1:9222/json/version';
      await start();
      await expect(validateBrowserUrl(url, true)).resolves.toMatch(
        /controls a real browser profile/,
      );
      await caps.close();
      await expect(validateBrowserUrl(url, true)).resolves.toBeUndefined();
    });

    it('drops recording frames of a page that the policy refuses', async () => {
      const addFrame = jest.spyOn(ScreenRecorderService.prototype, 'addFrame');
      await start();
      await caps.startRecording();
      const onFrame = cdp.Page.screencastFrame.mock.calls[0][0];
      const show = async (url: string, data: string) => {
        cdp.Page.getFrameTree.mockResolvedValue({
          frameTree: { frame: { url } },
        });
        onFrame({ data, metadata: { timestamp: 0 }, sessionId: 1 });
        for (let i = 0; i < 10; i++) await Promise.resolve();
      };
      allowDocumentRequest.mockImplementation(
        (url: string) => !url.includes('/settings'),
      );
      await show('https://example.com/home', 'A');
      await show('https://example.com/settings/account', 'B');
      await show('https://example.com/home', 'C');
      expect(addFrame.mock.calls.map(([data]) => data)).toEqual(['A', 'C']);
      addFrame.mockRestore();
    });

    describe('type()', () => {
      const REFUSED = {
        success: false,
        error:
          'Blocked by browser policy: credential-field (Ptah never types passwords, one-time codes or recovery codes)',
      };
      const typeInto = (
        probe: () => Promise<unknown>,
      ): Promise<{ success: boolean; error?: string }> => {
        cdp.Runtime.evaluate
          .mockResolvedValueOnce({
            result: { value: { found: true }, type: 'object' },
          })
          .mockImplementationOnce(probe);
        return caps.type('#field', 'hello');
      };
      const descriptor = (type: string) => ({
        result: {
          value: {
            editable: true,
            type,
            autocomplete: '',
            name: '',
            id: 'field',
            ariaLabel: '',
            placeholder: '',
          },
        },
      });

      it('types into a normal field', async () => {
        await start();
        expect(await typeInto(async () => descriptor('text'))).toEqual({
          success: true,
        });
        expect(cdp.Input.insertText).toHaveBeenCalledWith({ text: 'hello' });
      });

      it.each<[string, () => Promise<unknown>]>([
        ['a password field', async () => descriptor('password')],
        ['an unreadable target', async () => ({ result: { value: null } })],
        ['a probe exception', async () => ({ exceptionDetails: {} })],
        ['a failed probe', () => Promise.reject(new Error('gone'))],
      ])('refuses %s and never inserts text', async (_name, probe) => {
        const onCredentialFieldRefused = jest.fn();
        await start({ onCredentialFieldRefused });
        expect(await typeInto(probe)).toEqual(REFUSED);
        expect(cdp.Input.insertText).not.toHaveBeenCalled();
        expect(onCredentialFieldRefused).toHaveBeenCalledTimes(1);
      });

      it('does not probe in sandbox mode', async () => {
        await caps.navigate(IDENTITY_PAGE);
        cdp.Runtime.evaluate.mockResolvedValueOnce({
          result: { value: { found: true }, type: 'object' },
        });
        expect(await caps.type('#field', 'x')).toEqual({ success: true });
        expect(cdp.Input.insertText).toHaveBeenCalledTimes(1);
      });
    });

    describe('close and timers', () => {
      it('closes gracefully, once, for concurrent calls', async () => {
        await start();
        await Promise.all([caps.close(), caps.close(), caps.dispose()]);
        await caps.close();
        expect(browserCdp.Browser.close).toHaveBeenCalledTimes(1);
        expect(cdp.close).toHaveBeenCalledTimes(1);
        expect(killsBeforeExit).toBe(0);
        expect(kill).toHaveBeenCalledTimes(1);
      });

      it('kills the browser when it does not exit in 10 seconds', async () => {
        await start();
        browserCdp.Browser.close.mockResolvedValue(undefined);
        jest.useFakeTimers();
        const closed = caps.close();
        await jest.advanceTimersByTimeAsync(9_999);
        expect(kill).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        await closed;
        expect(kill).toHaveBeenCalledTimes(1);
      });

      it('uses the browser endpoint when the tab is gone, and then restarts', async () => {
        await start();
        const disconnect = cdp.on.mock.calls.find(
          ([event]) => event === 'disconnect',
        )?.[1];
        disconnect();
        expect(caps.isConnected()).toBe(false);
        expect(await caps.getCurrentUrl()).toBeUndefined();
        browserCdp.Browser.close.mockRejectedValueOnce(new Error('not open'));
        await caps.navigate(IDENTITY_PAGE);
        expect(cdpMock.default).toHaveBeenCalledWith({
          port: 9222,
          target: 'ws://127.0.0.1:9222/b',
        });
        expect(killsBeforeExit).toBe(0);
        expect(launches()).toBe(2);
      });

      it('closes after 30 idle minutes and reports the 8 hour limit', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        await start();
        expect((await caps.status()).autoCloseInMs).toBe(8 * 60 * 60 * 1000);
        await jest.advanceTimersByTimeAsync(30 * 60 * 1000 - 1);
        expect(caps.isConnected()).toBe(true);
        await jest.advanceTimersByTimeAsync(1);
        expect(caps.isConnected()).toBe(false);
        expect(browserCdp.Browser.close).toHaveBeenCalledTimes(1);
      });
    });

    it('getCurrentUrl() reads the top frame and launches nothing', async () => {
      expect(await caps.getCurrentUrl()).toBeUndefined();
      expect(launches()).toBe(0);
      await start();
      expect(await caps.getCurrentUrl()).toBe('https://example.com/');
      cdp.Page.getFrameTree.mockResolvedValueOnce({
        frameTree: {
          frame: { url: 'https://example.com/', urlFragment: '#inbox' },
        },
      });
      expect(await caps.getCurrentUrl()).toBe('https://example.com/#inbox');
      cdp.Page.getFrameTree.mockRejectedValueOnce(new Error('gone'));
      expect(await caps.getCurrentUrl()).toBeUndefined();
    });
  });
});
