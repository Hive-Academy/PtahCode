import { connect } from 'node:net';
import { WebSocket } from 'ws';
import type { WorkerPaths } from '@ptah-extension/worker-runtime';
import type {
  Admin2,
  AdminMethod,
  WorkerMethodParams,
  WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import { assertPrivateAdminSocket, runningEndpoint } from './status';

export type Operator = <K extends keyof Admin2>(
  method: K,
  input: Admin2[K][0],
) => Promise<Admin2[K][1]>;

/**
 * The running worker does not expose a profile 2 local admin channel (e.g. a
 * legacy profile 1 worker without `endpoint.admin`).
 */
export class Admin2UnavailableError extends Error {
  readonly code = 'ADMIN2_UNAVAILABLE';
  constructor() {
    super('Running worker does not support profile 2 local administration');
    this.name = 'Admin2UnavailableError';
  }
}

/**
 * Calls one admin method on the running worker. The admin key never leaves
 * this process: `auth` carries an HMAC of the key over the connection's
 * `hello` challenge, so a listener that is not the worker learns nothing it
 * can reuse. As an early refusal, `endpoint.json` must name a live process of
 * this user and `hello` must carry this machine's worker ID.
 */
export async function adminCall<M extends AdminMethod>(
  paths: WorkerPaths,
  method: M,
  params: WorkerMethodParams<M>,
): Promise<WorkerMethodResult<M>> {
  const { adminProof, readAdminKey, workerMachineId } =
    await import('@ptah-extension/worker-runtime');
  const { PROTOCOL_VERSION, parseResult } =
    await import('@ptah-extension/worker-protocol');
  const endpoint = await runningEndpoint(paths);
  const socket = new WebSocket(
    `ws://${endpoint.host === '::1' ? '[::1]' : endpoint.host}:${endpoint.port}/rpc`,
    { handshakeTimeout: 2000 },
  );
  try {
    await waitForOpen(socket);
    const hello = parseResult(
      'hello',
      await request(socket, 'hello', {
        protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        client: { name: 'ptah-worker', version: '1' },
      }),
    );
    const expected = workerMachineId();
    if (
      !hello.ok ||
      hello.value.worker.machineId !== expected ||
      endpoint.machineId !== expected ||
      !hello.value.adminChallenge
    )
      throw new Error(
        'The listener on the worker port is not this worker; no admin proof was sent.',
      );
    const key = await readAdminKey(paths);
    await request(socket, 'auth', {
      adminProof: adminProof(key, hello.value.adminChallenge),
    });
    const parsed = parseResult(method, await request(socket, method, params));
    if (!parsed.ok) throw new Error('Invalid worker response');
    return parsed.value;
  } finally {
    closeSocket(socket);
  }
}

/**
 * Opens one authenticated local Admin2 session over the worker's private IPC
 * listener (never TCP), passes a typed {@link Operator} handle to `run`, and
 * closes the socket when done. Multiple calls share the socket so pagination
 * cursors stay valid.
 */
export async function withOperator<T>(
  paths: WorkerPaths,
  run: (operator: Operator) => Promise<T>,
): Promise<T> {
  const { adminProof, isAdminAddress, readAdminKey, workerMachineId } =
    await import('@ptah-extension/worker-runtime');
  const { ADMIN2_METHOD_SCHEMAS, parseResult, reply2Schema } =
    await import('@ptah-extension/worker-protocol');
  const endpoint = await runningEndpoint(paths);
  if (!endpoint.admin) throw new Admin2UnavailableError();
  if (!isAdminAddress(paths, endpoint.admin))
    throw new Error(
      'worker endpoint.json has an invalid admin address; no admin proof was sent',
    );
  await assertPrivateAdminSocket(paths, endpoint.admin);
  const expected = workerMachineId();
  if (endpoint.machineId !== expected)
    throw new Error(
      'The listener on the worker admin channel is not this worker; no admin proof was sent.',
    );
  const adminPath = endpoint.admin.path;
  const socket = new WebSocket('ws://localhost/rpc', {
    handshakeTimeout: 2000,
    createConnection: () => connect(adminPath),
  });
  try {
    await waitForOpen(socket);
    const hello = parseResult(
      'hello',
      await request(socket, 'hello', {
        protocol: { min: 2, max: 2 },
        client: { name: 'ptah-worker', version: '2' },
      }),
    );
    if (
      !hello.ok ||
      hello.value.protocol !== 2 ||
      hello.value.worker.machineId !== expected ||
      !hello.value.adminChallenge
    )
      throw new Error(
        'The listener on the worker admin channel is not this worker; no admin proof was sent.',
      );
    const key = await readAdminKey(paths);
    const auth = parseResult(
      'auth',
      await request(socket, 'auth', {
        adminProof: adminProof(key, hello.value.adminChallenge),
      }),
    );
    if (!auth.ok || auth.value.role !== 'admin')
      throw new Error('Worker admin authentication failed');

    const operator: Operator = async <K extends keyof Admin2>(
      method: K,
      input: Admin2[K][0],
    ): Promise<Admin2[K][1]> => {
      const checked = ADMIN2_METHOD_SCHEMAS[method].params.safeParse(input);
      if (!checked.success)
        throw new Error('Invalid operator request parameters');
      const raw = await requestFrame(socket, method, checked.data, 10_000);
      const parsed = reply2Schema(method).safeParse(raw);
      if (!parsed.success) throw new Error('Invalid worker response');
      if (!parsed.data.ok)
        throw new Error(`Worker command failed: ${parsed.data.error.code}`);
      return parsed.data.result as Admin2[K][1];
    };
    return await run(operator);
  } finally {
    closeSocket(socket);
  }
}

export function createOperator(paths: WorkerPaths): Operator {
  return (method, input) =>
    withOperator(paths, (operator) => operator(method, input));
}

export function operatorCall<K extends keyof Admin2>(
  paths: WorkerPaths,
  method: K,
  input: Admin2[K][0],
): Promise<Admin2[K][1]> {
  return withOperator(paths, (operator) => operator(method, input));
}

function waitForOpen(socket: WebSocket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onOpen = () => {
      socket.off('error', onError);
      resolve();
    };
    const onError = (error: Error) => {
      socket.off('open', onOpen);
      reject(error);
    };
    socket.once('open', onOpen);
    socket.once('error', onError);
  });
}

function closeSocket(socket: WebSocket): void {
  // Suppress late error events raised during teardown of a failed handshake.
  socket.on('error', () => undefined);
  if (socket.readyState === WebSocket.OPEN) socket.close();
  else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
}

function requestFrame(
  socket: WebSocket,
  method: string,
  params: unknown,
  timeoutMs = 2000,
): Promise<unknown> {
  const id = `${Date.now()}-${Math.random()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('worker service is not running'));
    }, timeoutMs);
    const onMessage = (raw: Buffer) => {
      let frame: unknown;
      try {
        frame = JSON.parse(raw.toString('utf8'));
      } catch {
        // degradation-audit: reported - a non-JSON frame is not our reply; the
        // call still settles through its own reply or the timeout error.
        return;
      }
      if (
        !frame ||
        typeof frame !== 'object' ||
        !('id' in frame) ||
        frame.id !== id
      )
        return;
      cleanup();
      resolve(frame);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('worker service is not running'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('close', onClose);
    };
    socket.on('message', onMessage);
    socket.once('close', onClose);
    socket.send(JSON.stringify({ v: 1, kind: 'req', id, method, params }));
  });
}

async function request(
  socket: WebSocket,
  method: string,
  params: unknown,
): Promise<unknown> {
  const frame = await requestFrame(socket, method, params);
  if (
    frame &&
    typeof frame === 'object' &&
    'ok' in frame &&
    frame.ok === true &&
    'result' in frame
  )
    return frame.result;
  throw new Error(
    `Worker command failed${frame && typeof frame === 'object' ? errorCode(frame) : ''}`,
  );
}

/** The wire error code of a refused reply, as `: CODE`, or nothing. */
function errorCode(frame: object): string {
  if (
    !('error' in frame) ||
    typeof frame.error !== 'object' ||
    frame.error === null ||
    !('code' in frame.error) ||
    typeof frame.error.code !== 'string'
  )
    return '';
  return `: ${frame.error.code}`;
}
