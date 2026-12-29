/**
 * The request guard with a real Chrome: the address rules apply to the
 * requests of dedicated workers. No proxy runs, so only the guard decides.
 * Needs an installed Chrome, so it runs only with PTAH_REAL_CHROME=1 (the CI
 * job for real-process specs sets it).
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BrowserRequestGuard,
  type GuardedCdpClient,
} from './browser-request-guard';

// Chrome maps each *.probe name to the local server of this spec. The guard
// classifies the name with the address that this lookup gives.
jest.mock('../namespace-builders/host-resolver-process', () => ({
  resolverProcessLookup: async (host: string) => [
    { address: host === 'private.probe' ? '192.168.10.10' : '93.184.216.34' },
  ],
}));

const describeWithChrome =
  process.env['PTAH_REAL_CHROME'] === '1' ? describe : describe.skip;

/** Worker code that reports which requests got an answer. */
function probeSource(tag: string, port: number): string {
  const at = (host: string, path: string) =>
    `http://${host}.probe:${port}/${tag}-${path}`;
  return `
    const answer = (url) => fetch(url).then(() => 'sent', () => 'refused');
    let imported = 'sent';
    try { importScripts('${at('private', 'import')}'); } catch { imported = 'refused'; }
    Promise.all([answer('${at('public', 'fetch')}'), answer('${at('private', 'fetch')}')])
      .then(([open, closed]) => postMessage([open, closed, imported].join(' ')));`;
}

/** Page expression: starts a worker from the script and resolves its message. */
function startWorker(source: string): string {
  return `new Promise((done) => {
    const url = URL.createObjectURL(new Blob([${JSON.stringify(source)}], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.onmessage = (event) => done(event.data);
    worker.onerror = () => done('worker error');
  })`;
}

/** Worker code that starts a second worker and passes its message on. */
function nestedSource(source: string): string {
  return `
    const url = URL.createObjectURL(new Blob([${JSON.stringify(source)}], { type: 'text/javascript' }));
    const child = new Worker(url);
    child.onmessage = (event) => postMessage(event.data);
    child.onerror = () => postMessage('worker error');`;
}

describeWithChrome('browser request guard, real Chrome', () => {
  let server: Server;
  let port: number;
  const seen: string[] = [];
  // Run after a test timeout too, so a failure leaves no Chrome behind.
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push(request.url ?? '');
      response.writeHead(200, {
        'content-type': request.url?.startsWith('/frame')
          ? 'text/html'
          : 'text/javascript',
        'access-control-allow-origin': '*',
      });
      response.end(
        request.url === '/frame'
          ? `<script>Promise.all([
               ${startWorker(probeSource('frame', port))},
               ${startWorker(nestedSource(probeSource('framenested', port)))},
             ]).then((results) => parent.postMessage(results, '*'));</script>`
          : '',
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('applies the address rules to dedicated workers', async () => {
    const { launch } = await import('chrome-launcher');
    const CDP = (await import('chrome-remote-interface')).default;
    const chrome = await launch({
      chromeFlags: [
        '--headless=new',
        '--site-per-process',
        '--host-resolver-rules=MAP *.probe 127.0.0.1',
      ],
    });
    cleanups.push(() => chrome.kill());
    const version = await CDP.Version({ port: chrome.port });
    const browser = await CDP({ target: version.webSocketDebuggerUrl });
    cleanups.push(() => browser.close().catch(() => undefined));
    const created = await CDP.New({ port: chrome.port });
    const tab = await CDP({ port: chrome.port, target: created.id });
    cleanups.push(() => tab.close().catch(() => undefined));
    const guard = new BrowserRequestGuard(
      // The launcher passes the same clients untyped.
      tab as unknown as GuardedCdpClient,
      browser as unknown as GuardedCdpClient,
      {
        profile: () => undefined,
        workspaceRoots: () => [],
        allowLocalhost: () => false,
      },
    );
    await tab.Page.enable();
    await guard.install();

    const loaded = tab.Page.loadEventFired();
    await tab.Page.navigate({ url: `http://public.probe:${port}/frame-top` });
    await loaded;
    const evaluate = async (expression: string): Promise<unknown> =>
      (
        await tab.Runtime.evaluate({
          expression,
          awaitPromise: true,
          returnByValue: true,
        })
      ).result.value;

    await expect(
      evaluate(startWorker(probeSource('page', port))),
    ).resolves.toBe('sent refused refused');
    await expect(
      evaluate(startWorker(nestedSource(probeSource('nested', port)))),
    ).resolves.toBe('sent refused refused');
    await expect(
      evaluate(`new Promise((done) => {
        addEventListener('message', (event) => done(event.data));
        const frame = document.createElement('iframe');
        frame.src = 'http://other.probe:${port}/frame';
        document.body.append(frame);
      })`),
    ).resolves.toEqual(['sent refused refused', 'sent refused refused']);

    expect(seen.filter((url) => /-(fetch|import)$/.test(url)).sort()).toEqual([
      '/frame-fetch',
      '/framenested-fetch',
      '/nested-fetch',
      '/page-fetch',
    ]);
  }, 60_000);
});
