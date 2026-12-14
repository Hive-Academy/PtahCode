import { randomBytes } from 'node:crypto';
import {
  createServer,
  STATUS_CODES,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { Socket } from 'node:net';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { Clock, RemoteRendererGateway } from '../ports';
import type { RemoteLog } from '../log';
import type { DeviceStore } from '../store/device-store';
import { BIND_HOST, HTTP_LIMITS } from '../remote-access.constants';
import { WsHost, rejectUpgrade } from '../ws/ws-host';
import type { RemoteClientHub } from '../ws/remote-client-hub';
import { HostObservation } from './host-observation';
import { RefusalLog } from './refusal-log';
import {
  classifyRequest,
  type Classification,
  type RouteTarget,
} from './route-table';
import { createStaticResolver, type StaticResolver } from './static-files';
import { securityHeaders } from './security-headers';
import { rendererHtml } from './renderer-html';
import { sessionEndpoint } from './session-endpoint';
import { pairingEndpoint, type PairingDeps } from './pairing-endpoint';
import { uploadEndpoint, type UploadEndpointStore } from './upload-endpoint';
import type { AllowedAuthority } from './origin-policy';

export interface HttpHostOptions extends Omit<
  PairingDeps,
  'listenerInstanceId' | 'isAccepting' | 'store' | 'refusals'
> {
  host?: string;
  rendererDir: string;
  assetsDir: string;
  store: PairingDeps['store'] & Pick<DeviceStore, 'verify'>;
  hub: RemoteClientHub;
  /** RT-06 answers 503 until the service supplies its upload store. */
  uploads?: UploadEndpointStore;
  gateway: RemoteRendererGateway;
  clock: Clock;
  log: RemoteLog;
}
function errorResponse(res: ServerResponse, status: number) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, securityHeaders('error'));
  res.end(JSON.stringify({ reason: STATUS_CODES[status] }));
}

/** One instance per bind, including each restart on the same port. */
export class HttpHost {
  readonly listenerInstanceId = randomBytes(16).toString('hex');
  readonly server = createServer(
    {
      requireHostHeader: false,
      requestTimeout: HTTP_LIMITS.requestTimeoutMs,
      headersTimeout: HTTP_LIMITS.headersTimeoutMs,
      keepAliveTimeout: HTTP_LIMITS.keepAliveTimeoutMs,
    },
    (req, res) => this.handle(req, res),
  );
  private readonly files: StaticResolver;
  private readonly observation: HostObservation;
  private readonly refusals: RefusalLog;
  private readonly ws: WsHost;
  private started = false;
  private stopping?: Promise<void>;
  constructor(private readonly options: HttpHostOptions) {
    if (options.host !== undefined && options.host !== BIND_HOST)
      throw Error('IPv4 loopback required');
    this.files = createStaticResolver(options.rendererDir, options.assetsDir);
    this.observation = new HostObservation(options.clock, options.log);
    this.refusals = new RefusalLog(options.clock, options.log);
    this.ws = new WsHost({
      ...options,
      listenerInstanceId: this.listenerInstanceId,
    });
    this.server.maxHeadersCount = HTTP_LIMITS.maxHeadersCount;
    this.server.maxConnections = HTTP_LIMITS.maxConnections;
    this.server.on('checkContinue', (req, res) => this.handle(req, res));
    this.server.on('checkExpectation', (req, res) => this.handle(req, res));
    this.server.on('upgrade', (req, socket, head) =>
      this.upgrade(req, socket as Socket, head),
    );
    this.server.on('connect', (req, socket) =>
      this.upgrade(req, socket as Socket, Buffer.alloc(0)),
    );
  }
  listen(port: number): Promise<number> {
    if (this.started || this.stopping) throw Error('Listener already used');
    this.started = true;
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen({ host: BIND_HOST, port }, () => {
        this.server.off('error', reject);
        const address = this.server.address();
        if (!address || typeof address === 'string')
          return reject(Error('Listener unavailable'));
        resolve(address.port);
      });
    });
  }
  isAccepting(id: string) {
    return (
      id === this.listenerInstanceId && this.server.listening && !this.stopping
    );
  }
  stopAccepting(): Promise<void> {
    return (this.stopping ??= new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    }));
  }
  private classify(req: IncomingMessage, isUpgrade: boolean): Classification {
    const headers = req.headersDistinct;
    // Node silently truncates headers at maxHeadersCount. Fail closed if Origin could be hidden.
    const host =
      headers['host']?.length === 1 &&
      req.rawHeaders.length < 2 * HTTP_LIMITS.maxHeadersCount
        ? req.headers.host
        : undefined;
    const result = classifyRequest(
      {
        method: req.method ?? '',
        rawUrl: req.url ?? '',
        host,
        origin: req.headers.origin,
        isUpgrade,
        headers: req.headers,
      },
      this.options.allowed,
      this.files,
    );
    // HostObservation.observe() already gates tightly on its own (loopback Host plus an
    // https-forwarded authority); skipping it here only for a 'host' refusal would also skip
    // the P2-Q1 proxied-loopback refusal it exists to diagnose.
    if (host) this.observation.observe(req.headers, this.options.allowed);
    return result;
  }
  private upgrade(req: IncomingMessage, socket: Socket, head: Buffer) {
    const route = this.classify(req, true);
    socket.on('error', () => socket.destroy());
    if (route.outcome === 'refuse') {
      this.options.log.event('http', {
        method: req.method,
        routeId: 'refused',
        status: route.status,
      });
      return rejectUpgrade(socket, route.status);
    }
    if (!this.isAccepting(this.listenerInstanceId))
      return rejectUpgrade(socket, 503);
    this.ws.upgrade(req, socket, head, route.authority);
  }
  private handle(req: IncomingMessage, res: ServerResponse) {
    const route = this.classify(req, false);
    res.once('finish', () =>
      this.options.log.event('http', {
        method: req.method,
        routeId: route.outcome === 'route' ? route.row.id : 'refused',
        status: res.statusCode,
      }),
    );
    if (route.outcome === 'refuse') return errorResponse(res, route.status);
    // RT-06 sends 100 Continue itself, only after auth and quota reservation.
    const upload =
      route.target.kind === 'api' && route.target.name === 'upload';
    if (req.headers.expect === '100-continue' && !upload) res.writeContinue();
    void this.respond(req, res, route.target, route.authority).catch(() =>
      errorResponse(res, 500),
    );
  }
  private async respond(
    req: IncomingMessage,
    res: ServerResponse,
    target: RouteTarget,
    matched: AllowedAuthority,
  ) {
    const { listenerInstanceId, options } = this;
    if (target.kind === 'api') {
      if (target.name === 'session')
        return sessionEndpoint(
          req,
          res,
          options.store,
          matched,
          listenerInstanceId,
        );
      if (target.name === 'pair')
        return pairingEndpoint(req, res, matched, {
          ...options,
          refusals: this.refusals,
          listenerInstanceId,
          isAccepting: (id) => this.isAccepting(id),
        });
      if (target.name === 'upload')
        return options.uploads
          ? uploadEndpoint(req, res, matched, {
              devices: options.store,
              uploads: options.uploads,
              listenerInstanceId,
              log: options.log,
            })
          : errorResponse(res, 503);
      return errorResponse(res, 405);
    }
    if (target.kind === 'renderer-html') {
      const root = await realpath(options.rendererDir);
      const path = join(root, 'index.html');
      // degradation-audit: reported - a missing or moved index.html is answered with HTTP 404.
      if ((await realpath(path).catch(() => null)) !== path)
        return errorResponse(res, 404);
      const file = await open(path, 'r');
      try {
        const body = rendererHtml(await file.readFile('utf8'), matched);
        res.writeHead(200, {
          ...securityHeaders('renderer-html'),
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        options.log.event('renderer build not compatible');
        errorResponse(res, 500);
      } finally {
        await file.close();
      }
      return;
    }
    const { path, cache, mime } = target.file;
    // degradation-audit: reported - a missing static file is answered with HTTP 404.
    const file = await open(path, 'r').catch(() => null);
    if (!file) return errorResponse(res, 404);
    const pairPage =
      target.kind === 'pair-asset' && mime.startsWith('text/html');
    res.writeHead(200, {
      ...securityHeaders(pairPage ? 'pair-html' : cache),
      'Content-Type': mime,
    });
    if (req.method === 'HEAD') {
      await file.close();
      res.end();
      return;
    }
    const stream = file.createReadStream();
    stream.on('error', () => res.destroy());
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  }
}
