/**
 * Local forward proxy of the sandbox browser.
 *
 * Chrome sends every connection of the sandbox session here. The proxy resolves
 * the name once, applies the host rules to that answer, and connects to an
 * address of the same answer. A connection that cannot be judged is refused.
 * When the proxy stops, Chrome has no other route: its connections fail.
 */

import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import type { Duplex } from 'node:stream';
import {
  classifyHost,
  hostBlockedReason,
  isProfileDebugPort,
  type HostLookup,
} from '../namespace-builders/private-network';

export interface BrowserConnectionProxyOptions {
  /** Read for each connection, so a settings change applies at once. */
  readonly allowLocalhost: () => boolean;
  readonly lookup: HostLookup;
  /** Ports of this computer that Ptah itself listens on. Read per connection. */
  readonly ownPorts?: () => ReadonlySet<number>;
  /** Called when the proxy stops without {@link BrowserConnectionProxy.stop}. */
  readonly onFailure?: (reason: string) => void;
  readonly maxConnections?: number;
  readonly maxHeaderBytes?: number;
  readonly connectTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

export interface BrowserConnectionProxy {
  readonly port: number;
  stop(): Promise<void>;
}

const PROXY_HOST = '127.0.0.1';
const MAX_CONNECTIONS = 512;
const MAX_HEADER_BYTES = 64 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 5 * 60_000;

/** Headers that belong to one connection and are not forwarded. */
const HOP_HEADERS: readonly string[] = [
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
];

/**
 * Ports of the servers that run in this process (MCP server, remote access,
 * provider proxies, sign-in callbacks). Node has no public list of them.
 */
export function listeningPortsOfThisProcess(): ReadonlySet<number> {
  const handles = (
    process as unknown as { _getActiveHandles?: () => unknown[] }
  )._getActiveHandles?.();
  const ports = new Set<number>();
  for (const handle of handles ?? []) {
    if (handle instanceof net.Server && handle.listening) {
      const address = handle.address();
      if (address !== null && typeof address === 'object') {
        ports.add(address.port);
      }
    }
  }
  return ports;
}

/** Answers like Electron `session.resolveProxy`: "DIRECT" or a proxy list. */
export type SystemProxyResolver = (url: string) => Promise<string>;

/** A proxy script can answer differently per URL, so more than one is asked. */
const PROXY_PROBE_URLS: readonly string[] = [
  'http://example.com/',
  'https://example.com/',
  'https://www.google.com/',
];

/** True unless the system answers "DIRECT" for every probe URL. */
export async function systemProxyInUse(
  resolveProxy: SystemProxyResolver,
): Promise<boolean> {
  try {
    const answers = await Promise.all(PROXY_PROBE_URLS.map(resolveProxy));
    return answers.some((answer) => answer.trim() !== 'DIRECT');
  } catch {
    // degradation-audit: optional-capability - without an answer the session
    // keeps the system network settings, and the status says so.
    return true;
  }
}

/** Chrome flags that send every connection through the proxy on `port`. */
export function connectionProxyFlags(port: number): string[] {
  return [
    `--proxy-server=http://${PROXY_HOST}:${port}`,
    // Without this entry Chrome connects to loopback hosts directly.
    '--proxy-bypass-list=<-loopback>',
    '--disable-quic',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
}

const devToolsPorts = new Set<number>();

/** Registers the DevTools port of a Chrome that Ptah runs. */
export function holdDevToolsPort(port: number): () => void {
  devToolsPorts.add(port);
  return () => {
    devToolsPorts.delete(port);
  };
}

/** Every port of this computer that the browser must never reach. */
export function ptahPorts(): ReadonlySet<number> {
  return new Set([...listeningPortsOfThisProcess(), ...devToolsPorts]);
}

interface Target {
  readonly host: string;
  readonly port: number;
}

class Refusal extends Error {
  constructor(
    readonly status: 403 | 502,
    message: string,
  ) {
    super(message);
  }
}

/** `host:port` of a CONNECT request, IPv6 in brackets. */
function parseAuthority(authority: string): Target | undefined {
  const match = /^(\[[^\]]+\]|[^:/@[\]]+):(\d{1,5})$/.exec(authority);
  if (!match) {
    return undefined;
  }
  const port = Number(match[2]);
  if (port < 1 || port > 65_535) {
    return undefined;
  }
  return { host: match[1].replace(/^\[|\]$/g, ''), port };
}

/**
 * Compares the address value, not the text: an IPv4-mapped or an expanded form
 * of an address of this computer matches too.
 */
function isThisComputer(address: string): boolean {
  // Includes the NAT64 and IPv4-compatible forms, which the list does not map.
  if (classifyHost(address) === 'loopback') {
    return true;
  }
  const own = new net.BlockList();
  own.addSubnet('0.0.0.0', 8);
  own.addSubnet('127.0.0.0', 8);
  own.addAddress('::', 'ipv6');
  own.addAddress('::1', 'ipv6');
  // A lookup can add a zone id; the list takes none.
  const plain = (value: string): string => value.replace(/%.*$/, '');
  const family = (value: string): 'ipv4' | 'ipv6' =>
    net.isIPv4(value) ? 'ipv4' : 'ipv6';
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      own.addAddress(plain(entry.address), family(entry.address));
    }
  }
  const target = plain(address);
  return own.check(target, family(target));
}

/**
 * The addresses that a connection to `target` may use.
 *
 * @throws Refusal when the host rules or the port rules refuse it, or when the
 *   name has no address.
 */
async function checkedAddresses(
  target: Target,
  options: BrowserConnectionProxyOptions,
  proxyPort: number,
): Promise<string[]> {
  const host = target.host.toLowerCase().replace(/\.$/, '');
  let addresses: string[];
  if (net.isIP(host) !== 0) {
    addresses = [host];
  } else if (classifyHost(host) === 'loopback') {
    addresses = ['127.0.0.1', '::1'];
  } else {
    try {
      const answer = await options.lookup(host, { all: true });
      addresses = answer.map(({ address }) => address);
    } catch {
      throw new Refusal(502, `The address of ${host} could not be resolved.`);
    }
    if (addresses.length === 0) {
      throw new Refusal(502, `The address of ${host} could not be resolved.`);
    }
  }

  const reason = await hostBlockedReason(
    host,
    options.allowLocalhost(),
    async () => addresses.map((address) => ({ address })),
  );
  if (reason !== undefined) {
    throw new Refusal(403, reason);
  }

  const ownPort =
    target.port === proxyPort || options.ownPorts?.().has(target.port) === true;
  if (
    isProfileDebugPort(target.port) ||
    (ownPort && addresses.some(isThisComputer))
  ) {
    throw new Refusal(
      403,
      `Blocked: port ${target.port} is used by Ptah. It is never allowed.`,
    );
  }
  return addresses;
}

/** Connects to the first address that answers. */
async function connectFirst(
  addresses: readonly string[],
  port: number,
  timeoutMs: number,
): Promise<net.Socket> {
  let failure: unknown;
  for (const address of addresses) {
    try {
      return await new Promise<net.Socket>((resolve, reject) => {
        const socket = net.connect({ host: address, port });
        const timer = setTimeout(
          () => socket.destroy(new Error('Connect timed out')),
          timeoutMs,
        );
        socket.once('connect', () => {
          clearTimeout(timer);
          resolve(socket);
        });
        socket.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
    } catch (error) {
      failure = error;
    }
  }
  throw new Refusal(
    502,
    `Could not connect: ${failure instanceof Error ? failure.message : String(failure)}`,
  );
}

function forwardedHeaders(
  headers: http.IncomingHttpHeaders,
): http.OutgoingHttpHeaders {
  const result: http.OutgoingHttpHeaders = { ...headers };
  for (const name of HOP_HEADERS) {
    delete result[name];
  }
  return result;
}

/** Starts the proxy on a free loopback port. */
export async function startBrowserConnectionProxy(
  options: BrowserConnectionProxyOptions,
): Promise<BrowserConnectionProxy> {
  const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const sockets = new Set<Duplex>();
  let port = 0;
  let stopping = false;

  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };

  const open = async (target: Target): Promise<net.Socket> => {
    const addresses = await checkedAddresses(target, options, port);
    const socket = await connectFirst(addresses, target.port, connectTimeoutMs);
    if (stopping) {
      socket.destroy();
      throw new Refusal(502, 'The browser is closing.');
    }
    track(socket);
    socket.setTimeout(idleTimeoutMs, () => socket.destroy());
    return socket;
  };

  const server = http.createServer({
    maxHeaderSize: options.maxHeaderBytes ?? MAX_HEADER_BYTES,
  });
  server.maxConnections = options.maxConnections ?? MAX_CONNECTIONS;

  server.on('connection', (socket: net.Socket) => {
    track(socket);
    socket.on('error', () => socket.destroy());
  });

  server.on('connect', (request, client: net.Socket, head: Buffer) => {
    const reply = (status: number, text: string): void => {
      client.end(
        `HTTP/1.1 ${status} ${text}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
      );
    };
    const target = parseAuthority(request.url ?? '');
    if (!target) {
      reply(400, 'Bad Request');
      return;
    }
    client.setTimeout(idleTimeoutMs, () => client.destroy());
    open(target).then(
      (upstream) => {
        if (client.destroyed) {
          upstream.destroy();
          return;
        }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) {
          upstream.write(head);
        }
        upstream.on('error', () => client.destroy());
        upstream.on('close', () => client.destroy());
        client.on('close', () => upstream.destroy());
        client.pipe(upstream);
        upstream.pipe(client);
      },
      (error: unknown) => {
        const status = error instanceof Refusal ? error.status : 502;
        reply(status, status === 403 ? 'Forbidden' : 'Bad Gateway');
      },
    );
  });

  server.on('request', (request, response) => {
    const refuse = (status: number, message: string): void => {
      response.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        connection: 'close',
      });
      response.end(message);
    };
    const raw = request.url ?? '';
    const url = URL.canParse(raw) ? new URL(raw) : undefined;
    if (url?.protocol !== 'http:') {
      refuse(400, 'Bad Request');
      return;
    }
    const target = {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port === '' ? 80 : Number(url.port),
    };
    // Watched from the start: the client can leave during the name lookup.
    let clientGone = false;
    let connection: net.Socket | undefined;
    response.on('close', () => {
      clientGone = true;
      connection?.destroy();
    });
    open(target).then(
      (upstream) => {
        if (clientGone) {
          upstream.destroy();
          return;
        }
        connection = upstream;
        const forwarded = http.request({
          createConnection: () => upstream,
          method: request.method,
          path: `${url.pathname}${url.search}`,
          headers: { ...forwardedHeaders(request.headers), host: url.host },
          setHost: false,
        });
        forwarded.on('response', (answer) => {
          response.writeHead(
            answer.statusCode ?? 502,
            forwardedHeaders(answer.headers),
          );
          answer.pipe(response);
          answer.on('error', () => response.destroy());
        });
        forwarded.on('error', () => {
          if (response.headersSent) {
            response.destroy();
          } else {
            refuse(502, 'The server closed the connection.');
          }
        });
        request.pipe(forwarded);
      },
      (error: unknown) => {
        refuse(
          error instanceof Refusal ? error.status : 502,
          error instanceof Error ? error.message : String(error),
        );
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, PROXY_HOST, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  port = (server.address() as net.AddressInfo).port;

  const fail = (reason: string): void => {
    if (stopping) {
      return;
    }
    void stop();
    options.onFailure?.(reason);
  };
  server.on('error', (error) => fail(error.message));
  server.on('close', () => fail('The browser proxy stopped.'));

  function stop(): Promise<void> {
    if (stopping) {
      return Promise.resolve();
    }
    stopping = true;
    return new Promise((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) {
        socket.destroy();
      }
    });
  }

  return { port, stop };
}
