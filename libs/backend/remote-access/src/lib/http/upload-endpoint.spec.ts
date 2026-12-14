import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { Clock } from '../ports';
import { AdmissionControl } from '../service/admission-control';
import { PairingCodeManager } from '../pairing/pairing-code-manager';
import { RemoteClientHub } from '../ws/remote-client-hub';
import { DeviceStore } from '../store/device-store';
import {
  RemoteUploadStore,
  type UploadLimits,
} from '../store/remote-upload-store';
import { HttpHost, type HttpHostOptions } from './http-host';
import { AllowedAuthorities } from './origin-policy';
import {
  nodeUploadWriter,
  uploadEndpoint,
  type UploadEndpointDeps,
  type UploadWriter,
} from './upload-endpoint';

const clock: Clock = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (t) => clearInterval(t),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t),
};
const matched = {
  class: 'loopback',
  scheme: 'http',
  authority: { host: '127.0.0.1', port: 7777 },
} as const;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const UUID_NAME =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\.[a-z0-9]{1,10})?$/;

let dir: string;
let log: { event: jest.Mock };
let uploads: RemoteUploadStore;
let verify: jest.Mock;
let deviceRef: string;

function openStore(limits?: Partial<UploadLimits>) {
  uploads = new RemoteUploadStore(dir, clock, log, { limits });
  deviceRef = uploads.deviceRef('device-a');
  return uploads;
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ptah-upload-'));
  log = { event: jest.fn() };
  verify = jest.fn((token: string) =>
    token === 'good'
      ? { ok: true, record: { deviceId: 'device-a' } }
      : { ok: false, reason: 'revoked' },
  );
  openStore({
    fileBytes: 100,
    imageBytes: 50,
    deviceBytes: 150,
    deviceFiles: 3,
  });
});
afterEach(async () => {
  uploads.stop();
  await rm(dir, { recursive: true, force: true });
});

/** Yields until `done()` holds; fails after 2s of wall-clock time, not turns. */
async function until(done: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (await done()) return;
    await new Promise((r) => setImmediate(r));
  }
  if (await done()) return;
  throw Error('condition never held');
}
const gone = (path: string) =>
  stat(path).then(
    () => false,
    () => true,
  );

/** A body the test feeds by hand; `read` records every pull of the endpoint. */
function body(headers: Record<string, string | string[] | undefined>) {
  const read = jest.fn();
  const req = new Readable({ read }) as Readable & {
    headers: Record<string, unknown>;
    headersDistinct: Record<string, string[]>;
    complete: boolean;
  };
  const all: Record<string, string | string[] | undefined> = {
    authorization: 'Bearer good',
    'x-ptah-upload-kind': 'file',
    ...headers,
  };
  req.headers = {};
  req.headersDistinct = {};
  for (const [name, value] of Object.entries(all)) {
    if (value === undefined) continue;
    req.headers[name] = Array.isArray(value) ? value.join(', ') : value;
    req.headersDistinct[name] = Array.isArray(value) ? value : [value];
  }
  req.complete = false;
  req.once('end', () => (req.complete = true));
  return { req, read };
}
function response() {
  const calls: string[] = [];
  const res = {
    headersSent: false,
    destroyed: false,
    writeHead: jest.fn((status: number, _headers?: Record<string, string>) => {
      calls.push('writeHead');
      res.headersSent = true;
      return status;
    }),
    writeContinue: jest.fn(() => calls.push('continue')),
    end: jest.fn(),
    destroy: jest.fn(),
  };
  const status = () => res.writeHead.mock.calls[0]?.[0] as number | undefined;
  const headers = () =>
    res.writeHead.mock.calls[0]?.[1] as Record<string, string> | undefined;
  const json = () => JSON.parse(res.end.mock.calls[0][0] as string);
  return { res, status, headers, json, calls };
}
function run(
  req: Readable,
  res: ReturnType<typeof response>['res'],
  deps: Partial<UploadEndpointDeps> = {},
) {
  return uploadEndpoint(
    req as unknown as IncomingMessage,
    res as unknown as ServerResponse,
    matched,
    {
      devices: { verify },
      uploads,
      listenerInstanceId: 'listener',
      log,
      ...deps,
    },
  );
}
/** Runs one request whose whole body is `chunks`. */
async function upload(
  headers: Record<string, string | string[] | undefined>,
  chunks: Buffer[],
  deps: Partial<UploadEndpointDeps> = {},
) {
  const { req, read } = body(headers);
  const out = response();
  const done = run(req, out.res, deps);
  for (const chunk of chunks) req.push(chunk);
  req.push(null);
  await done;
  return { ...out, read };
}

describe('auth', () => {
  it.each([
    ['missing', undefined],
    ['not a bearer', 'Basic Z29vZA=='],
    ['refused by the device store', 'Bearer bad'],
  ])(
    'returns 401 for a %s token without reserving or reading',
    async (_, auth) => {
      const reserve = jest.spyOn(uploads, 'reserve');
      const { req, read } = body({
        authorization: auth,
        'content-length': '3',
      });
      const out = response();
      await run(req, out.res);
      expect(out.status()).toBe(401);
      expect(reserve).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(req.readableFlowing).toBeNull();
      expect(out.res.writeContinue).not.toHaveBeenCalled();
    },
  );
  it('checks the bearer exactly as RT-04 does', async () => {
    await upload({}, [Buffer.from('abc')]);
    expect(verify).toHaveBeenCalledWith('good', {
      authorityClass: 'loopback',
      listenerInstanceId: 'listener',
      markExpired: false,
    });
  });
});

describe('request headers', () => {
  it.each([
    { 'x-ptah-upload-kind': undefined },
    { 'x-ptah-upload-kind': 'video' },
    { 'x-ptah-upload-kind': ['file', 'image'] },
    { 'x-ptah-upload-ext': '../etc' },
    { 'x-ptah-upload-ext': 'TXT' },
    { 'x-ptah-upload-ext': 'abcdefghijk' },
    { 'x-ptah-upload-ext': ['txt', 'png'] },
    { 'content-length': '-1' },
  ])('refuses %o with 400 before reserving', async (headers) => {
    const reserve = jest.spyOn(uploads, 'reserve');
    const { req, read } = body(headers);
    const out = response();
    await run(req, out.res);
    expect(out.status()).toBe(400);
    expect(reserve).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a successful upload', () => {
  it('streams a file to the reserved path and publishes its size', async () => {
    const extend = jest.spyOn(uploads, 'extend');
    const chunks = [
      Buffer.from('hello '),
      Buffer.from('remote '),
      Buffer.from('world'),
    ];
    const out = await upload({ 'x-ptah-upload-ext': 'txt' }, chunks);
    expect(out.status()).toBe(200);
    const result = out.json();
    expect(result).toEqual({
      uploadId: result.uploadId,
      kind: 'file',
      size: 18,
    });
    // Checked chunk by chunk, not once at the end.
    expect(extend.mock.calls.map(([, bytes]) => bytes)).toEqual([0, 6, 13, 18]);
    const deviceDir = uploads.deviceDir(deviceRef);
    const [name] = await readdir(deviceDir);
    expect(name).toBe(result.uploadId + '.txt');
    expect(name).toMatch(UUID_NAME);
    const path = join(deviceDir, name);
    expect(await readFile(path, 'utf8')).toBe('hello remote world');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(deviceDir)).mode & 0o777).toBe(0o700);
    expect(uploads.usage(deviceRef)).toEqual({ files: 1, bytes: 18 });
  });
  it('sniffs an image and reports its media type', async () => {
    const out = await upload(
      { 'x-ptah-upload-kind': 'image', 'content-length': String(PNG.length) },
      [PNG.subarray(0, 3), PNG.subarray(3)],
    );
    expect(out.status()).toBe(200);
    expect(out.json()).toMatchObject({
      kind: 'image',
      size: PNG.length,
      mediaType: 'image/png',
    });
  });
  it('sends 100 Continue only after the reservation', async () => {
    const reserve = jest.spyOn(uploads, 'reserve');
    const { req } = body({ expect: '100-continue', 'content-length': '2' });
    const out = response();
    const done = run(req, out.res);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(out.res.writeContinue).toHaveBeenCalledTimes(1);
    req.push(Buffer.from('ok'));
    req.push(null);
    await done;
    expect(out.calls).toEqual(['continue', 'writeHead']);
  });
});

describe('limits and quota', () => {
  it('returns 413 from the reservation, before the first byte is read', async () => {
    const { req, read } = body({ 'content-length': '101' });
    const out = response();
    await run(req, out.res);
    expect(out.status()).toBe(413);
    expect(read).not.toHaveBeenCalled();
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
  });
  it('returns 429 from the reservation, before the first byte is read', async () => {
    for (let i = 0; i < 3; i++)
      expect(
        (await upload({ 'content-length': '1' }, [Buffer.from('x')])).status(),
      ).toBe(200);
    const { req, read } = body({ 'content-length': '1' });
    const out = response();
    await run(req, out.res);
    expect(out.status()).toBe(429);
    expect(read).not.toHaveBeenCalled();
  });
  it('stops reading at the kind limit with 413 and removes the partial file', async () => {
    const abort = jest.spyOn(uploads, 'abort');
    const { req } = body({ 'x-ptah-upload-ext': 'bin' });
    const out = response();
    const done = run(req, out.res);
    req.push(Buffer.alloc(60));
    req.push(Buffer.alloc(60));
    await done;
    expect(out.status()).toBe(413);
    expect(out.headers()).toMatchObject({ Connection: 'close' });
    expect(abort).toHaveBeenCalledTimes(1);
    await until(
      async () => (await readdir(uploads.deviceDir(deviceRef))).length === 0,
    );
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
    // The rest of the body is left unread.
    expect(req.readableEnded).toBe(false);
  });
  it('stops reading with 429 when growth past the reservation exceeds the quota', async () => {
    expect(
      (await upload({ 'content-length': '100' }, [Buffer.alloc(100)])).status(),
    ).toBe(200);
    const abort = jest.spyOn(uploads, 'abort');
    // The declared length is honoured at reservation; extra bytes must grow it.
    const out = await upload({ 'content-length': '10' }, [
      Buffer.alloc(10),
      Buffer.alloc(45),
    ]);
    expect(out.status()).toBe(429);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(uploads.usage(deviceRef)).toEqual({ files: 1, bytes: 100 });
  });
  it('lets exactly one of two concurrent uploads over the quota through', async () => {
    const first = body({ 'content-length': '80' });
    const second = body({ 'content-length': '80' });
    const a = response();
    const b = response();
    // Both requests reach the endpoint before either body byte arrives.
    const runs = [run(first.req, a.res), run(second.req, b.res)];
    first.req.push(Buffer.alloc(80));
    first.req.push(null);
    second.req.push(Buffer.alloc(80));
    second.req.push(null);
    await Promise.all(runs);
    expect([a.status(), b.status()]).toEqual([200, 429]);
    expect(second.read).not.toHaveBeenCalled();
    expect(uploads.usage(deviceRef)).toEqual({ files: 1, bytes: 80 });
  });
});

describe('failure, abort and revoke', () => {
  it('returns 415 for a non-image body of kind image and removes the file', async () => {
    const abort = jest.spyOn(uploads, 'abort');
    const publish = jest.spyOn(uploads, 'publish');
    const out = await upload({ 'x-ptah-upload-kind': 'image' }, [
      Buffer.from('not an image'),
    ]);
    expect(out.status()).toBe(415);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    await until(
      async () => (await readdir(uploads.deviceDir(deviceRef))).length === 0,
    );
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
  });
  it('answers a failed write with a bare 500, removes the file and logs only safe fields', async () => {
    const writer: UploadWriter = {
      open: async () => ({
        write: () => Promise.reject(Error('EIO ' + dir + '/secret-name.txt')),
        close: async () => undefined,
      }),
    };
    const abort = jest.spyOn(uploads, 'abort');
    const out = await upload(
      { 'x-ptah-upload-ext': 'txt' },
      [Buffer.from('abc')],
      { writer },
    );
    expect(out.status()).toBe(500);
    expect(out.json()).toEqual({ reason: 'Internal Server Error' });
    expect(abort).toHaveBeenCalledTimes(1);
    expect(log.event).toHaveBeenCalledWith('upload-failed', {
      routeId: 'RT-06',
      deviceRef,
      count: 3,
    });
    const logged = JSON.stringify(log.event.mock.calls);
    expect(logged).not.toContain('device-a');
    expect(logged).not.toContain('txt');
    expect(logged).not.toContain(dir);
  });
  it('never overwrites an existing file at the reserved path', async () => {
    const writer: UploadWriter = {
      open: async (target, path) => {
        await mkdir(target, { recursive: true });
        await writeFile(path, 'existing');
        existing = path;
        return nodeUploadWriter(uploads.guard).open(target, path);
      },
    };
    let existing: string | undefined;
    const write = jest.spyOn(writer, 'open');
    const abort = jest.spyOn(uploads, 'abort');
    const out = await upload({}, [Buffer.from('abc')], { writer });
    expect(write).toHaveBeenCalledTimes(1);
    expect(out.status()).toBe(500);
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
    // The failed exclusive create frees the slot but never deletes the file it did not create.
    expect(abort).toHaveBeenCalledWith(expect.any(String), {
      fileCreated: false,
    });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(await readFile(existing as string, 'utf8')).toBe('existing');
  });
  it('refuses to create the file through a symlinked device directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ptah-upload-outside-'));
    try {
      await mkdir(uploads.root, { recursive: true });
      await symlink(outside, uploads.deviceDir(deviceRef), 'dir');
      const out = await upload({}, [Buffer.from('abc')]);
      expect(out.status()).toBe(500);
      expect(await readdir(outside)).toEqual([]);
      expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
  it('releases the reservation when the client goes away while the file is being opened', async () => {
    let opened!: () => void;
    const gate = new Promise<void>((r) => (opened = r));
    const handle = {
      write: jest.fn(async () => undefined),
      close: jest.fn(async () => undefined),
    };
    const writer: UploadWriter = {
      open: async () => {
        await gate;
        return handle;
      },
    };
    const abort = jest.spyOn(uploads, 'abort');
    const { req, read } = body({});
    const out = response();
    const done = run(req, out.res, { writer });
    await until(() => uploads.usage(deviceRef).files === 1);
    req.destroy();
    await until(() => req.destroyed);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    opened();
    await done;
    expect(read).not.toHaveBeenCalled();
    expect(handle.write).not.toHaveBeenCalled();
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledWith(expect.any(String), {
      fileCreated: true,
    });
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
    expect(out.res.writeHead).not.toHaveBeenCalled();
    expect(log.event).toHaveBeenCalledWith(
      'upload-aborted',
      expect.objectContaining({ routeId: 'RT-06', count: 0 }),
    );
    expect(req.listenerCount('close')).toBe(0);
  });
  it('aborts the reservation when the client goes away mid-body', async () => {
    const abort = jest.spyOn(uploads, 'abort');
    const { req } = body({});
    const out = response();
    const done = run(req, out.res);
    const extend = jest.spyOn(uploads, 'extend');
    req.push(Buffer.from('partial'));
    await until(() => extend.mock.calls.some(([, bytes]) => bytes === 7));
    req.destroy();
    await done;
    expect(abort).toHaveBeenCalledTimes(1);
    expect(out.res.writeHead).not.toHaveBeenCalled();
    expect(log.event).toHaveBeenCalledWith(
      'upload-aborted',
      expect.objectContaining({ routeId: 'RT-06' }),
    );
    await until(
      async () => (await readdir(uploads.deviceDir(deviceRef))).length === 0,
    );
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
  });
  it('stops a write a revoke interrupts and never publishes it; the directory stays deleted', async () => {
    const extend = jest.spyOn(uploads, 'extend');
    const publish = jest.spyOn(uploads, 'publish');
    const { req } = body({});
    const out = response();
    const done = run(req, out.res);
    req.push(Buffer.from('first'));
    await until(() => extend.mock.calls.some(([, bytes]) => bytes === 5));
    await uploads.revokeDevice(deviceRef);
    req.push(Buffer.from('second'));
    await done;
    expect(out.status()).toBe(410);
    expect(publish).not.toHaveBeenCalled();
    expect(await gone(uploads.deviceDir(deviceRef))).toBe(true);
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
  });
  it('refuses the publish of a body a revoke raced past its last chunk', async () => {
    const extend = jest.spyOn(uploads, 'extend');
    const publish = jest.spyOn(uploads, 'publish');
    const { req } = body({});
    const out = response();
    const done = run(req, out.res);
    req.push(Buffer.from('whole body'));
    await until(() => extend.mock.calls.some(([, bytes]) => bytes === 10));
    await uploads.revokeDevice(deviceRef);
    req.push(null);
    await done;
    expect(out.status()).toBe(410);
    expect(publish).toHaveReturnedWith({ ok: false, reason: 'revoked' });
    expect(await gone(uploads.deviceDir(deviceRef))).toBe(true);
    expect(uploads.usage(deviceRef)).toEqual({ files: 0, bytes: 0 });
  });
});

describe('RT-06 behind the HTTP host', () => {
  const host = '127.0.0.1:7777';
  const origin = 'http://' + host;
  let server: HttpHost;
  let options: HttpHostOptions;
  let port: number;
  let devices: DeviceStore;
  beforeEach(async () => {
    devices = new DeviceStore(dir, clock, () => true);
    await devices.load();
    const allowed = new AllowedAuthorities(7777, clock);
    options = {
      store: devices,
      uploads,
      allowed,
      clock,
      log,
      manager: new PairingCodeManager(clock),
      rendererDir: dir,
      assetsDir: resolve(
        __dirname,
        '../../../../../../apps/ptah-electron/src/assets/remote-access',
      ),
      hub: new RemoteClientHub(clock, devices, log),
      gateway: {
        dispatchRpc: jest.fn(),
        dispatchFireAndForget: jest.fn(),
        readStartupConfig: jest.fn(),
      },
      onPaired: jest.fn(),
      onSaveFailed: jest.fn(),
      admission: new AdmissionControl({
        allowlist: allowed,
        stopAccepting: jest.fn(),
        closeAll: jest.fn(),
        cancelCode: jest.fn(),
        bumpEpoch: jest.fn(),
        fallback: jest.fn(),
      }),
    };
  });
  afterEach(() => server.stopAccepting());
  async function listen(overrides: Partial<HttpHostOptions> = {}) {
    server = new HttpHost({ ...options, ...overrides });
    port = await server.listen(0);
    const { token } = await devices.createDevice({
      label: 'phone',
      originKind: 'loopback',
      listenerInstanceId: server.listenerInstanceId,
      epochAtCompare: 0,
    });
    return token;
  }
  function post(headers: Record<string, string>, payload: string) {
    return new Promise<{ status: number; body: string }>((done, fail) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/upload',
          agent: false,
          headers: {
            host,
            'content-length': String(payload.length),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () =>
            done({ status: res.statusCode ?? 0, body: text }),
          );
        },
      );
      req.on('error', fail);
      req.end(payload);
    });
  }
  it('applies the exact-Origin check, including Origin: null', async () => {
    const token = await listen();
    const reserve = jest.spyOn(uploads, 'reserve');
    const auth = {
      authorization: 'Bearer ' + token,
      'x-ptah-upload-kind': 'file',
    };
    for (const bad of [
      {},
      { origin: 'null' },
      { origin: 'http://evil.net' },
    ] as Record<string, string>[])
      expect((await post({ ...auth, ...bad }, 'abc')).status).toBe(403);
    expect(reserve).not.toHaveBeenCalled();
    expect((await post({ ...auth, origin }, 'abc')).status).toBe(200);
  });
  it('returns 401 for a missing bearer and stores the upload for a paired device', async () => {
    const token = await listen();
    const refused = await post({ origin, 'x-ptah-upload-kind': 'file' }, 'abc');
    expect(refused).toEqual({ status: 401, body: '{"reason":"invalid"}' });
    const ok = await post(
      {
        origin,
        authorization: 'Bearer ' + token,
        'x-ptah-upload-kind': 'file',
      },
      'remote bytes',
    );
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ kind: 'file', size: 12 });
  });
  it('answers 503 while the service supplies no upload store', async () => {
    const token = await listen({ uploads: undefined });
    const result = await post(
      {
        origin,
        authorization: 'Bearer ' + token,
        'x-ptah-upload-kind': 'file',
      },
      'abc',
    );
    expect(result.status).toBe(503);
  });
});
