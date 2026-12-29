import * as http from 'node:http';
import * as net from 'node:net';

/**
 * Loopback HTTP + WebSocket reverse proxy with injectable network faults for
 * the remote continuity measurement (TASK_2026_2647).
 *
 * The remote-access host checks that the Host header port equals its own
 * loopback port and checks Origin, so a raw TCP proxy fails. This proxy
 * parses each HTTP request, rewrites Host / Origin / Referer to the host
 * authority, and forwards WebSocket upgrades over a raw socket pair that
 * it controls.
 *
 * Modes:
 * - `normal`: forward everything.
 * - `blackhole`: forward nothing in either direction, but keep every socket
 *   open (both sides are paused; new connections are held). Models a
 *   suspended phone. When the mode ends, the sockets resume; a WebSocket
 *   whose host side closed meanwhile has its browser side destroyed (the
 *   reset a phone sees on wake).
 * - `down`: destroy every current socket and every new connection at once
 *   (network off).
 * - `slow`: delay every forwarded chunk by `slowDelayMs` in both directions,
 *   order kept.
 *
 * `resetAll()` destroys every current socket and keeps accepting (network
 * change).
 */
export type FaultMode = 'normal' | 'blackhole' | 'down' | 'slow';

export interface FaultCounters {
  readonly httpRequests: number;
  readonly wsUpgrades: number;
  readonly bytesUp: number;
  readonly bytesDown: number;
  readonly connections: number;
  readonly connectionsDestroyed: number;
  readonly upstreamErrors: number;
}

export interface FaultProxyOptions {
  readonly listenPort: number;
  readonly targetPort: number;
  readonly slowDelayMs?: number;
}

interface WsPair {
  readonly client: net.Socket;
  readonly upstream: net.Socket;
  upstreamClosedWhileBlackholed: boolean;
  /** Host bytes that arrived during a blackhole: delivered late, or dropped if the host closed. */
  held: Buffer[];
}

const LOOPBACK = '127.0.0.1';

export class FaultProxy {
  private readonly server: http.Server;
  private targetPort: number;
  private mode: FaultMode = 'normal';
  private slowDelayMs: number;
  private readonly clientSockets = new Set<net.Socket>();
  private readonly upstreamSockets = new Set<net.Socket>();
  private readonly wsPairs = new Set<WsPair>();
  private readonly pausedSockets = new Set<net.Socket>();
  /** WebSocket host sides keep reading in a blackhole, so a host close is seen at once. */
  private readonly wsUpstreams = new Set<net.Socket>();
  private held: Array<() => void> = [];

  // Byte totals of sockets that already closed; open sockets are summed live.
  private closedBytesUp = 0;
  private closedBytesDown = 0;
  private base = this.zeroCounters();
  private httpRequests = 0;
  private wsUpgrades = 0;
  private connections = 0;
  private connectionsDestroyed = 0;
  private upstreamErrors = 0;

  constructor(private readonly options: FaultProxyOptions) {
    this.targetPort = options.targetPort;
    this.slowDelayMs = options.slowDelayMs ?? 1500;
    this.server = http.createServer((req, res) => this.onRequest(req, res));
    // Long, so an idle keep-alive socket does not close itself during a blackhole.
    this.server.keepAliveTimeout = 15 * 60_000;
    this.server.on('connection', (socket) => this.onConnection(socket));
    this.server.on('upgrade', (req, socket, head) =>
      this.onUpgrade(req, socket as net.Socket, head),
    );
    this.server.on('clientError', (_err, socket) => socket.destroy());
  }

  get port(): number {
    return this.options.listenPort;
  }

  get origin(): string {
    return `http://${LOOPBACK}:${this.options.listenPort}`;
  }

  get target(): number {
    return this.targetPort;
  }

  get currentMode(): FaultMode {
    return this.mode;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.options.listenPort, LOOPBACK, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    this.destroyEverything();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  setTarget(port: number): void {
    this.targetPort = port;
  }

  setSlowDelay(ms: number): void {
    this.slowDelayMs = ms;
  }

  setMode(next: FaultMode): void {
    const previous = this.mode;
    this.mode = next;
    if (next === 'down') {
      this.destroyEverything();
      return;
    }
    if (next === 'blackhole') {
      for (const socket of [...this.clientSockets, ...this.upstreamSockets]) {
        if (!socket.destroyed && !this.wsUpstreams.has(socket)) {
          socket.pause();
          this.pausedSockets.add(socket);
        }
      }
      return;
    }
    if (previous === 'blackhole') this.leaveBlackhole();
  }

  /** Network change: every current connection dies, new ones work. */
  resetAll(): void {
    this.destroyEverything();
  }

  counters(): FaultCounters {
    const now = this.rawCounters();
    return {
      httpRequests: now.httpRequests - this.base.httpRequests,
      wsUpgrades: now.wsUpgrades - this.base.wsUpgrades,
      bytesUp: now.bytesUp - this.base.bytesUp,
      bytesDown: now.bytesDown - this.base.bytesDown,
      connections: now.connections - this.base.connections,
      connectionsDestroyed:
        now.connectionsDestroyed - this.base.connectionsDestroyed,
      upstreamErrors: now.upstreamErrors - this.base.upstreamErrors,
    };
  }

  reset(): void {
    this.base = this.rawCounters();
  }

  // ------------------------------------------------------------ internals

  private zeroCounters(): FaultCounters {
    return {
      httpRequests: 0,
      wsUpgrades: 0,
      bytesUp: 0,
      bytesDown: 0,
      connections: 0,
      connectionsDestroyed: 0,
      upstreamErrors: 0,
    };
  }

  private rawCounters(): FaultCounters {
    let up = this.closedBytesUp;
    let down = this.closedBytesDown;
    for (const socket of this.clientSockets) {
      up += socket.bytesRead;
      down += socket.bytesWritten;
    }
    return {
      httpRequests: this.httpRequests,
      wsUpgrades: this.wsUpgrades,
      bytesUp: up,
      bytesDown: down,
      connections: this.connections,
      connectionsDestroyed: this.connectionsDestroyed,
      upstreamErrors: this.upstreamErrors,
    };
  }

  private onConnection(socket: net.Socket): void {
    this.connections += 1;
    if (this.mode === 'down') {
      this.connectionsDestroyed += 1;
      socket.destroy();
      return;
    }
    this.clientSockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => {
      this.clientSockets.delete(socket);
      this.pausedSockets.delete(socket);
      this.closedBytesUp += socket.bytesRead;
      this.closedBytesDown += socket.bytesWritten;
    });
    if (this.mode === 'blackhole') {
      socket.pause();
      this.pausedSockets.add(socket);
    }
  }

  private trackUpstream(socket: net.Socket): void {
    this.upstreamSockets.add(socket);
    socket.once('close', () => {
      this.upstreamSockets.delete(socket);
      this.pausedSockets.delete(socket);
    });
    if (this.mode === 'blackhole' && !this.wsUpstreams.has(socket)) {
      socket.pause();
      this.pausedSockets.add(socket);
    }
  }

  private destroyEverything(): void {
    const all = [...this.clientSockets, ...this.upstreamSockets];
    this.connectionsDestroyed += this.clientSockets.size;
    for (const socket of all) socket.destroy();
    this.wsPairs.clear();
    this.pausedSockets.clear();
    this.held = [];
  }

  private leaveBlackhole(): void {
    const paused = [...this.pausedSockets];
    this.pausedSockets.clear();
    for (const pair of [...this.wsPairs]) {
      if (pair.upstreamClosedWhileBlackholed || pair.upstream.destroyed) {
        // Like TCP: data the host sent before it gave up never arrives; the phone gets a reset.
        this.wsPairs.delete(pair);
        pair.held = [];
        pair.client.destroy();
      } else {
        const held = pair.held;
        pair.held = [];
        for (const chunk of held) pair.client.write(chunk);
      }
    }
    for (const socket of paused) {
      if (!socket.destroyed) socket.resume();
    }
    const held = this.held;
    this.held = [];
    for (const run of held) run();
  }

  /** Run now, or hold until the blackhole ends. */
  private whenForwarding(run: () => void): void {
    if (this.mode === 'blackhole') {
      this.held.push(run);
      return;
    }
    run();
  }

  /** Ordered writer that adds the slow-mode delay to each chunk. */
  private writer(to: NodeJS.WritableStream & { destroyed?: boolean }): {
    write(chunk: Buffer): void;
    end(): void;
  } {
    let lastDue = 0;
    const schedule = (fn: () => void): void => {
      if (this.mode !== 'slow' && lastDue <= Date.now()) {
        fn();
        return;
      }
      const delay = this.mode === 'slow' ? this.slowDelayMs : 0;
      const due = Math.max(Date.now() + delay, lastDue);
      lastDue = due;
      setTimeout(fn, Math.max(0, due - Date.now()));
    };
    return {
      write: (chunk) =>
        schedule(() => {
          if (!to.destroyed) to.write(chunk);
        }),
      end: () =>
        schedule(() => {
          if (!to.destroyed) to.end();
        }),
    };
  }

  private acceptsAuthority(req: http.IncomingMessage): boolean {
    // Reject duplicates before rewriting raw headers, including extra Host
    // fields that Node discards from req.headers.
    const { host, origin } = req.headersDistinct;
    if (host?.length !== 1) return false;
    const authority = host[0].toLowerCase();
    if (
      authority !== `${LOOPBACK}:${this.port}` &&
      authority !== `localhost:${this.port}`
    )
      return false;
    return (
      !origin || (origin.length === 1 && origin[0] === `http://${authority}`)
    );
  }

  private rewriteHeaders(raw: readonly string[]): string[][] {
    const authority = `${LOOPBACK}:${this.targetPort}`;
    const pairs: string[][] = [];
    for (let i = 0; i < raw.length; i += 2) {
      const name = raw[i];
      let value = raw[i + 1];
      const lower = name.toLowerCase();
      if (lower === 'host') value = authority;
      else if (lower === 'origin') value = `http://${authority}`;
      else if (lower === 'referer') {
        try {
          const url = new URL(value);
          value = `http://${authority}${url.pathname}${url.search}`;
        } catch {
          value = `http://${authority}/`;
        }
      }
      pairs.push([name, value]);
    }
    return pairs;
  }

  private rewriteLocation(value: string): string {
    return value
      .split(`${LOOPBACK}:${this.targetPort}`)
      .join(`${LOOPBACK}:${this.options.listenPort}`);
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.acceptsAuthority(req)) {
      res.writeHead(421).end();
      return;
    }
    this.httpRequests += 1;
    // Buffer the request body until the upstream request exists.
    const early: Buffer[] = [];
    let ended = false;
    const collect = (chunk: Buffer): void => {
      early.push(chunk);
    };
    req.on('data', collect);
    req.once('end', () => {
      ended = true;
    });
    req.on('error', () => undefined);

    this.whenForwarding(() => {
      if (res.destroyed) return;
      const headers = this.rewriteHeaders(req.rawHeaders);
      const headerObject: http.OutgoingHttpHeaders = {};
      for (const [name, value] of headers) {
        const key = name.toLowerCase();
        if (key === 'connection' || key === 'keep-alive') continue;
        const prior = headerObject[key];
        headerObject[key] =
          prior === undefined
            ? value
            : ([] as string[]).concat(prior as string, value);
      }
      const upstreamReq = http.request({
        host: LOOPBACK,
        port: this.targetPort,
        method: req.method,
        path: req.url,
        headers: headerObject,
        agent: false,
      });
      upstreamReq.on('socket', (socket) => this.trackUpstream(socket));
      upstreamReq.on('error', () => {
        this.upstreamErrors += 1;
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(502, { 'content-type': 'text/plain' });
          res.end('fault-proxy: upstream unreachable');
        } else {
          res.destroy();
        }
      });
      upstreamReq.on('response', (upstreamRes) => {
        const out: http.OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          if (name === 'connection' || name === 'keep-alive') continue;
          out[name] =
            name === 'location' && typeof value === 'string'
              ? this.rewriteLocation(value)
              : value;
        }
        const toClient = this.writer(res);
        const writeHead = (): void => {
          if (!res.destroyed && !res.headersSent) {
            res.writeHead(upstreamRes.statusCode ?? 502, out);
          }
        };
        if (this.mode === 'slow') setTimeout(writeHead, this.slowDelayMs);
        else writeHead();
        upstreamRes.on('data', (chunk: Buffer) => toClient.write(chunk));
        upstreamRes.on('end', () => toClient.end());
        upstreamRes.on('error', () => res.destroy());
      });
      res.on('close', () => {
        if (!upstreamReq.destroyed) upstreamReq.destroy();
      });

      const toUpstream = this.writer(upstreamReq);
      req.off('data', collect);
      for (const chunk of early) toUpstream.write(chunk);
      if (ended) toUpstream.end();
      else {
        req.on('data', (chunk: Buffer) => toUpstream.write(chunk));
        req.once('end', () => toUpstream.end());
      }
    });
  }

  private onUpgrade(
    req: http.IncomingMessage,
    client: net.Socket,
    head: Buffer,
  ): void {
    if (!this.acceptsAuthority(req)) {
      client.destroy();
      return;
    }
    this.wsUpgrades += 1;
    client.on('error', () => undefined);
    this.whenForwarding(() => {
      if (client.destroyed) return;
      const upstream = net.connect(this.targetPort, LOOPBACK);
      this.wsUpstreams.add(upstream);
      upstream.once('close', () => this.wsUpstreams.delete(upstream));
      this.trackUpstream(upstream);
      const pair: WsPair = {
        client,
        upstream,
        upstreamClosedWhileBlackholed: false,
        held: [],
      };
      this.wsPairs.add(pair);
      upstream.on('error', () => {
        this.upstreamErrors += 1;
      });
      const toClient = this.writer(client);
      const toUpstream = this.writer(upstream);
      upstream.once('connect', () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        for (const [name, value] of this.rewriteHeaders(req.rawHeaders)) {
          lines.push(`${name}: ${value}`);
        }
        // Through the ordered writer: slow mode delays the handshake upstream
        // too, and the headers stay ahead of the head bytes.
        toUpstream.write(Buffer.from(`${lines.join('\r\n')}\r\n\r\n`));
        if (head.length > 0) toUpstream.write(head);
      });
      upstream.on('data', (chunk: Buffer) => {
        if (this.mode === 'blackhole') pair.held.push(chunk);
        else toClient.write(chunk);
      });
      client.on('data', (chunk: Buffer) => toUpstream.write(chunk));

      const onUpstreamGone = (): void => {
        if (this.mode === 'blackhole') {
          pair.upstreamClosedWhileBlackholed = true;
          return;
        }
        this.wsPairs.delete(pair);
        if (this.mode === 'slow') toClient.end();
        else client.destroy();
      };
      upstream.once('end', onUpstreamGone);
      upstream.once('close', onUpstreamGone);
      client.once('close', () => {
        this.wsPairs.delete(pair);
        upstream.destroy();
      });
      if (this.mode === 'blackhole') {
        client.pause();
        this.pausedSockets.add(client);
      }
    });
  }
}
