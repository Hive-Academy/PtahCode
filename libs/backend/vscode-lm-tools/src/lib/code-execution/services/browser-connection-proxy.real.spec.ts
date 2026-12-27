/**
 * The sandbox session with a real Chrome: its page connections pass the proxy,
 * and the port rules apply to them. Needs an installed Chrome, so it runs only
 * with PTAH_REAL_CHROME=1 (the CI job for real-process specs sets it).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { blockProfileDebugPort } from '../namespace-builders/private-network';
import { ChromeLauncherBrowserCapabilities } from './chrome-launcher-browser-capabilities';

const describeWithChrome =
  process.env['PTAH_REAL_CHROME'] === '1' ? describe : describe.skip;

/**
 * Three local servers in their own process, because the browser may not reach
 * the ports of the process that runs it. They report each request line.
 */
const SERVERS_SOURCE = `
const http = require('node:http');
const ports = [];
for (let index = 0; index < 3; index++) {
  const server = http.createServer((request, response) => {
    process.send({ index, line: 'GET ' + request.url });
    response.writeHead(200, {
      'content-type': 'text/html',
      'access-control-allow-origin': '*',
    });
    response.end('<title>local</title>');
  });
  server.on('upgrade', (request, socket) => {
    process.send({ index, line: 'UPGRADE ' + request.url });
    socket.destroy();
  });
  server.listen(0, '127.0.0.1', () => {
    ports[index] = server.address().port;
    if (ports.filter(Boolean).length === 3) process.send({ ports });
  });
}
process.on('disconnect', () => process.exit(0));
`;

interface LocalServers {
  readonly ports: readonly number[];
  /** Request lines that reached each server, upgrades included. */
  readonly seen: readonly string[][];
  readonly child: ChildProcess;
}

function startServers(): Promise<LocalServers> {
  const child = spawn(process.execPath, ['-e', SERVERS_SOURCE], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const seen: string[][] = [[], [], []];
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.on('message', (message) => {
      const { ports, index, line } = message as {
        ports?: number[];
        index: number;
        line: string;
      };
      if (ports) {
        resolve({ ports, seen, child });
      } else {
        seen[index].push(line);
      }
    });
  });
}

describeWithChrome('sandbox browser connections, real Chrome', () => {
  it('applies the port rules to every page connection', async () => {
    const { ports, seen, child } = await startServers();
    const [page, open, closed] = ports;
    const release = blockProfileDebugPort(closed);
    const browser = new ChromeLauncherBrowserCapabilities();
    browser.configureSession({ headless: true, allowLocalhost: true });
    try {
      await expect(
        browser.navigate(`http://127.0.0.1:${page}/`),
      ).resolves.toMatchObject({ success: true, title: 'local' });

      await expect(
        browser.evaluate(
          `Promise.all([${open}, ${closed}].flatMap((port) => [
             new Promise((done) => {
               const socket = new WebSocket('ws://127.0.0.1:' + port + '/socket');
               socket.onerror = socket.onopen = () => done();
             }),
             fetch('http://127.0.0.1:' + port + '/data').catch(() => undefined),
           ])).then(() => 'done')`,
        ),
      ).resolves.toEqual({ value: 'done', type: 'string' });

      expect(seen[1]).toEqual(
        expect.arrayContaining(['UPGRADE /socket', 'GET /data']),
      );
      expect(seen[2]).toEqual([]);
    } finally {
      release();
      await browser.close();
      child.kill();
    }
  }, 60_000);
});
