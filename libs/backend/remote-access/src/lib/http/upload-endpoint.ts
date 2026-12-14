import { mkdir, open } from 'node:fs/promises';
import {
  STATUS_CODES,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { Writable } from 'node:stream';
import { resolveImageMediaType } from '@ptah-extension/shared';
import type { RemoteLog } from '../log';
import type { DeviceStore } from '../store/device-store';
import {
  UPLOAD_EXTENSION_PATTERN,
  type ExtendResult,
  type RemoteUploadStore,
} from '../store/remote-upload-store';
import { originKind, type AllowedAuthority } from './origin-policy';
import { securityHeaders } from './security-headers';

/** The `RemoteUploadStore` surface RT-06 drives. */
export type UploadEndpointStore = Pick<
  RemoteUploadStore,
  'deviceRef' | 'reserve' | 'extend' | 'publish' | 'abort'
>;

/** An open upload file. */
export interface UploadFileHandle {
  write(chunk: Buffer): Promise<void>;
  close(): Promise<void>;
}
/** File effect of RT-06: creates the reserved file, never an existing one. */
export interface UploadWriter {
  open(dir: string, path: string): Promise<UploadFileHandle>;
}
export const nodeUploadWriter: UploadWriter = {
  async open(dir, path) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = await open(path, 'wx', 0o600);
    return {
      write: async (chunk) => {
        // A write may be partial; continue from the current position until done.
        for (let offset = 0; offset < chunk.length;) {
          const { bytesWritten } = await file.write(
            chunk,
            offset,
            chunk.length - offset,
          );
          offset += bytesWritten;
        }
      },
      close: () => file.close(),
    };
  },
};

export interface UploadEndpointDeps {
  devices: Pick<DeviceStore, 'verify'>;
  uploads: UploadEndpointStore;
  listenerInstanceId: string;
  log: Pick<RemoteLog, 'event'>;
  writer?: UploadWriter;
}

type Refusal = Exclude<ExtendResult, { ok: true }>['reason'];
/** The bytes `sniffMediaType` inspects. */
const SNIFF_BYTES = 16;

/** Stops the body read with `status`; the read side is not drained. */
class UploadStop extends Error {
  constructor(readonly status: number) {
    super('upload stopped');
  }
}
/** The client went away before the body ended. */
class BodyAborted extends Error {
  constructor() {
    super('upload body aborted');
  }
}

/**
 * Quota and limit refusals of the store. `revoked` and `gone` both mean the
 * upload no longer exists for this device (a revoke bumped its generation, or
 * the record was dropped), so the client receives 410 Gone for either.
 */
function refusalStatus(reason: Refusal): number {
  if (reason === 'quota') return 429;
  if (reason === 'revoked' || reason === 'gone') return 410;
  return 413;
}

function reply(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  close = false,
): void {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    ...securityHeaders(status === 200 || status === 401 ? 'api' : 'error'),
    // Unread body bytes would stall a kept-alive socket.
    ...(close ? { Connection: 'close' } : {}),
  });
  res.end(JSON.stringify(body));
}

function refuse(res: ServerResponse, status: number, close = false): void {
  reply(res, status, { reason: STATUS_CODES[status] }, close);
}

function singleHeader(
  req: IncomingMessage,
  name: string,
): string | undefined | null {
  const values = req.headersDistinct[name];
  if (values === undefined) return undefined;
  return values.length === 1 ? values[0] : null;
}

/** RT-06 `POST /api/upload`: one authenticated, bounded, streamed upload. */
export async function uploadEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  matched: AllowedAuthority,
  deps: UploadEndpointDeps,
): Promise<void> {
  // Same check as RT-04; nothing past the headers is read before it passes.
  const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const verdict = token
    ? deps.devices.verify(token, {
        authorityClass: originKind(matched.class),
        listenerInstanceId: deps.listenerInstanceId,
        markExpired: false,
      })
    : ({ ok: false, reason: 'invalid' } as const);
  if (!verdict.ok) return reply(res, 401, { reason: verdict.reason });

  const kind = singleHeader(req, 'x-ptah-upload-kind');
  const ext = singleHeader(req, 'x-ptah-upload-ext');
  const length = singleHeader(req, 'content-length');
  if (
    (kind !== 'image' && kind !== 'file') ||
    ext === null ||
    (ext !== undefined && !UPLOAD_EXTENSION_PATTERN.test(ext)) ||
    length === null ||
    (length !== undefined && !/^\d+$/.test(length))
  )
    return refuse(res, 400);

  const { uploads, log } = deps;
  const deviceRef = uploads.deviceRef(verdict.record.deviceId);
  const reserved = uploads.reserve(deviceRef, {
    kind,
    contentLength: length === undefined ? undefined : Number(length),
    ext,
  });
  if (!reserved.ok) return refuse(res, refusalStatus(reserved.reason));
  if (req.headers.expect === '100-continue') res.writeContinue();

  const { uploadId } = reserved;
  let received = 0;
  let file: UploadFileHandle | undefined;
  const fail = async (event: string, status?: number) => {
    // degradation-audit: reported - a failed close is part of the failure being reported; abort() still removes the file.
    await file?.close().catch(() => undefined);
    uploads.abort(uploadId);
    // SEC-16: route, device reference and byte count only.
    log.event(event, { routeId: 'RT-06', deviceRef, count: received });
    if (status !== undefined) refuse(res, status, true);
  };
  const check = (result: ExtendResult) => {
    if (!result.ok) throw new UploadStop(refusalStatus(result.reason));
  };

  const head: Buffer[] = [];
  let headBytes = 0;
  try {
    file = await (deps.writer ?? nodeUploadWriter).open(
      reserved.dir,
      reserved.path,
    );
    // A revoke between reservation and open must not let the write start.
    check(uploads.extend(uploadId, 0));
    await readBody(req, async (chunk) => {
      received += chunk.length;
      check(uploads.extend(uploadId, received));
      if (kind === 'image' && headBytes < SNIFF_BYTES) {
        head.push(chunk.subarray(0, SNIFF_BYTES - headBytes));
        headBytes += Math.min(chunk.length, SNIFF_BYTES - headBytes);
      }
      await file?.write(chunk);
    });
    await file.close();
    file = undefined;
  } catch (error) {
    if (error instanceof UploadStop)
      return fail('upload-refused', error.status);
    if (error instanceof BodyAborted) return fail('upload-aborted');
    return fail('upload-failed', 500);
  }

  let mediaType: string | undefined;
  if (kind === 'image') {
    mediaType =
      resolveImageMediaType(
        undefined,
        Buffer.concat(head).toString('base64'),
      ) ?? undefined;
    if (mediaType === undefined) return fail('upload-refused', 415);
  }
  const published = uploads.publish(uploadId, { size: received, mediaType });
  if (!published.ok)
    return fail('upload-refused', refusalStatus(published.reason));
  reply(res, 200, { ...published.upload });
}

/**
 * Feeds the body to `onChunk` one chunk at a time; the next chunk is read only
 * after the previous one settled, so the socket is paused while a write is
 * pending. A rejection of `onChunk` unpipes the body without draining it.
 */
function readBody(
  req: IncomingMessage,
  onChunk: (chunk: Buffer) => Promise<void>,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        onChunk(chunk).then(() => callback(), callback);
      },
    });
    const aborted = () => {
      if (req.complete) return;
      req.unpipe(sink);
      sink.destroy();
      reject(new BodyAborted());
    };
    sink.once('finish', () => {
      req.off('close', aborted);
      req.off('error', aborted);
      resolve();
    });
    sink.once('error', (error) => {
      req.off('close', aborted);
      req.off('error', aborted);
      reject(error);
    });
    req.once('close', aborted);
    req.once('error', aborted);
    req.pipe(sink);
  });
}
