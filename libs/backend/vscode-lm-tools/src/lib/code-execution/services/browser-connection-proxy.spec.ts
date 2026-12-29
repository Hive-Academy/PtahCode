/** Real loopback sockets: the proxy, a local server and a client. */

import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import {
  blockProfileDebugPort,
  type HostLookup,
} from '../namespace-builders/private-network';
import {
  connectionProxyFlags,
  listeningPortsOfThisProcess,
  startBrowserConnectionProxy,
  systemProxyInUse,
  type BrowserConnectionProxy,
  type BrowserConnectionProxyOptions,
} from './browser-connection-proxy';

const names: Record<string, string[]> = {
  'app.example': ['127.0.0.1'],
  'mixed.example': ['93.184.216.34', '10.0.0.1'],
  'meta.example': ['169.254.169.254'],
  'empty.example': [],
};
const lookup: HostLookup = async (host) => {
  const found = names[host];
  if (!found) {
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  }
  return found.map((address) => ({ address }));
};

describe('browser connection proxy', () => {
  const proxies: BrowserConnectionProxy[] = [];
  let target: http.Server;
  let targetPort: number;
  let requests: string[];

  beforeAll(async () => {
    target = http.createServer((request, response) => {
      requests.push(`${request.method} ${request.headers.host}${request.url}`);
      response.end('page');
    });
    await new Promise<void>((resolve) =>
      target.listen(0, '127.0.0.1', resolve),
    );
    targetPort = (target.address() as net.AddressInfo).port;
  });

  afterAll(() => {
    target.closeAllConnections();
    target.close();
  });

  beforeEach(() => {
    requests = [];
  });

  afterEach(async () => {
    await Promise.all(proxies.splice(0).map((proxy) => proxy.stop()));
  });

  async function start(
    options: Partial<BrowserConnectionProxyOptions> = {},
  ): Promise<BrowserConnectionProxy> {
    const proxy = await startBrowserConnectionProxy({
      allowLocalhost: () => true,
      lookup,
      ...options,
    });
    proxies.push(proxy);
    return proxy;
  }

  function get(
    proxy: BrowserConnectionProxy,
    url: string,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      http
        .request({ host: '127.0.0.1', port: proxy.port, path: url }, (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject)
        .end();
    });
  }

  /** Sends CONNECT, then `payload` through the tunnel. */
  function tunnel(
    proxy: BrowserConnectionProxy,
    authority: string,
    payload = '',
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(proxy.port, '127.0.0.1');
      let received = '';
      let sent = false;
      socket.on('data', (chunk) => {
        received += chunk;
        if (!sent && received.startsWith('HTTP/1.1 200')) {
          sent = true;
          socket.write(payload);
        }
      });
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
      socket.write(`CONNECT ${authority} HTTP/1.1\r\n\r\n`);
    });
  }

  const handshake =
    'GET /socket HTTP/1.1\r\nHost: app.example\r\nConnection: close\r\n\r\n';

  it('forwards a request and a tunnel to the checked address', async () => {
    const proxy = await start();

    await expect(
      get(proxy, `http://app.example:${targetPort}/a?b=1`),
    ).resolves.toEqual({ status: 200, body: 'page' });
    await expect(
      tunnel(proxy, `app.example:${targetPort}`, handshake),
    ).resolves.toContain('page');

    expect(requests).toEqual([
      `GET app.example:${targetPort}/a?b=1`,
      'GET app.example/socket',
    ]);
  });

  it('applies the current allowLocalhost value to requests and tunnels', async () => {
    let allow = false;
    const proxy = await start({ allowLocalhost: () => allow });
    const url = `http://127.0.0.1:${targetPort}/`;

    await expect(get(proxy, url)).resolves.toMatchObject({ status: 403 });
    await expect(tunnel(proxy, `localhost:${targetPort}`)).resolves.toContain(
      'HTTP/1.1 403',
    );
    expect(requests).toEqual([]);

    allow = true;
    await expect(get(proxy, url)).resolves.toMatchObject({ status: 200 });
  });

  it.each([
    ['meta.example:80', 403],
    ['169.254.169.254:80', 403],
    ['[fd00:ec2::254]:80', 403],
    ['missing.example:443', 502],
    ['empty.example:443', 502],
    ['nonsense', 400],
  ])('refuses %s with %i', async (authority, status) => {
    const proxy = await start();
    await expect(tunnel(proxy, authority)).resolves.toContain(
      `HTTP/1.1 ${status}`,
    );
  });

  it('refuses a name when one of its addresses is refused', async () => {
    const proxy = await start({ allowLocalhost: () => false });
    await expect(tunnel(proxy, 'mixed.example:443')).resolves.toContain(
      'HTTP/1.1 403',
    );
  });

  it('refuses its own port and the ports that Ptah listens on', async () => {
    const proxy = await start({ ownPorts: () => new Set([targetPort]) });

    for (const host of ['127.0.0.1', 'localhost', 'app.example', '0.0.0.0']) {
      await expect(tunnel(proxy, `${host}:${targetPort}`)).resolves.toContain(
        'HTTP/1.1 403',
      );
    }
    await expect(tunnel(proxy, `127.0.0.1:${proxy.port}`)).resolves.toContain(
      'HTTP/1.1 403',
    );
    expect(requests).toEqual([]);
  });

  it('opens no connection for a request that the client left', async () => {
    let answer: () => void = () => undefined;
    const slow: HostLookup = () =>
      new Promise((resolve) => {
        answer = () => resolve([{ address: '127.0.0.1' }]);
      });
    const proxy = await start({ lookup: slow });
    const connected = jest.fn();
    target.on('connection', connected);

    const request = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      path: `http://slow.example:${targetPort}/`,
    });
    request.on('error', () => undefined);
    request.end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(requests).toEqual([]);
    // The proxy may connect, but it must close that connection at once.
    const open = await new Promise<number>((resolve) =>
      target.getConnections((_error, count) => resolve(count)),
    );
    expect(open).toBe(0);
    target.removeListener('connection', connected);
  });

  it('refuses other written forms of the addresses of this computer', async () => {
    const proxy = await start({ ownPorts: () => new Set([targetPort]) });
    const interfaceAddresses = Object.values(os.networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .filter((entry) => entry.family === 'IPv4' && !entry.internal)
      .map((entry) => `[::ffff:${entry.address}]`);

    for (const host of [
      '[::ffff:127.0.0.1]',
      '[::ffff:0.0.0.0]',
      '[0:0:0:0:0:0:0:1]',
      '[0:0:0:0:0:0:0:0]',
      '[64:ff9b::127.0.0.1]',
      ...interfaceAddresses,
    ]) {
      await expect(tunnel(proxy, `${host}:${targetPort}`)).resolves.toContain(
        'HTTP/1.1 403',
      );
    }
    expect(requests).toEqual([]);
  });

  it('refuses a profile DevTools port', async () => {
    const release = blockProfileDebugPort(targetPort);
    try {
      const proxy = await start();
      await expect(
        get(proxy, `http://app.example:${targetPort}/`),
      ).resolves.toMatchObject({ status: 403 });
    } finally {
      release();
    }
  });

  it('lists the ports of the servers of this process', () => {
    expect(listeningPortsOfThisProcess().has(targetPort)).toBe(true);
  });

  it('closes open tunnels on stop, and takes no new connection', async () => {
    const onFailure = jest.fn();
    const proxy = await start({ onFailure });
    const socket = net.connect(proxy.port, '127.0.0.1');
    socket.write(`CONNECT app.example:${targetPort} HTTP/1.1\r\n\r\n`);
    await new Promise((resolve) => socket.once('data', resolve));
    const closed = new Promise((resolve) => socket.once('close', resolve));

    await proxy.stop();
    await closed;

    await expect(tunnel(proxy, `app.example:${targetPort}`)).rejects.toThrow(
      /ECONNREFUSED/,
    );
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('closes a tunnel that stays idle', async () => {
    const proxy = await start({ idleTimeoutMs: 100 });
    await expect(tunnel(proxy, `app.example:${targetPort}`)).resolves.toContain(
      'HTTP/1.1 200',
    );
  });
});

describe('system proxy detection', () => {
  it.each([
    [['DIRECT', 'DIRECT', 'DIRECT'], false],
    [['DIRECT', 'PROXY proxy.example:3128; DIRECT', 'DIRECT'], true],
    [['DIRECT', 'DIRECT', 'SOCKS5 proxy.example:1080'], true],
  ])('with the answers %j, in use is %s', async (answers, inUse) => {
    const resolveProxy = jest.fn();
    for (const answer of answers) {
      resolveProxy.mockResolvedValueOnce(answer);
    }
    await expect(systemProxyInUse(resolveProxy)).resolves.toBe(inUse);
    expect(
      resolveProxy.mock.calls.map(([url]) => new URL(url).protocol),
    ).toEqual(['http:', 'https:', 'https:']);
  });

  it('counts a failed question as in use', async () => {
    await expect(
      systemProxyInUse(async () => {
        throw new Error('no session');
      }),
    ).resolves.toBe(true);
  });

  it('gives the flags with the exact switch names', () => {
    expect(connectionProxyFlags(4100)).toEqual([
      '--proxy-server=http://127.0.0.1:4100',
      '--proxy-bypass-list=<-loopback>',
      '--disable-quic',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    ]);
  });
});
