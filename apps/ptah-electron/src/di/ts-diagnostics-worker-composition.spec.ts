import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import electron, { type UtilityProcess } from 'electron';
import { container } from 'tsyringe';
import { TypeScriptDiagnosticsProvider } from '@ptah-extension/workspace-intelligence';
import { registerElectronDiagnosticsWorker } from './ts-diagnostics-worker-composition';

jest.mock('electron', () => ({
  __esModule: true,
  default: { utilityProcess: { fork: jest.fn() } },
}));
jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  existsSync: jest.fn(),
}));
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  TypeScriptDiagnosticsProvider: {
    WORKER_SPAWNER: Symbol('diagnostics'),
    installWorkerSpawner: jest.fn(),
  },
}));

const fork = jest.mocked(electron.utilityProcess.fork);
const install = jest.mocked(TypeScriptDiagnosticsProvider.installWorkerSpawner);

function makeChild() {
  return Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    postMessage: jest.fn(),
    kill: jest.fn().mockReturnValue(true),
    pid: undefined as number | undefined,
  });
}

function setup() {
  const child = makeChild();
  fork.mockReturnValue(child as unknown as UtilityProcess);
  jest.mocked(existsSync).mockReturnValue(true);
  const scope = container.createChildContainer();
  registerElectronDiagnosticsWorker(scope, { warn: jest.fn() }, '/bundle');
  const spawn = install.mock.calls[0][0];
  expect(scope.resolve(TypeScriptDiagnosticsProvider.WORKER_SPAWNER)).toBe(
    spawn,
  );
  return { child, transport: spawn('/ts.js', 1024) };
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('keeps the thread default for a missing bundle', () => {
  jest.mocked(existsSync).mockReturnValue(false);
  const warn = jest.fn();
  registerElectronDiagnosticsWorker(
    container.createChildContainer(),
    { warn },
    '/bundle',
  );
  expect(warn).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
  expect(fork).not.toHaveBeenCalled();
});

it('passes the cap, relays messages and waits for exit on termination', async () => {
  const { child, transport } = setup();
  expect(fork).toHaveBeenCalledWith(
    join('/bundle', 'ts-diagnostics-worker.mjs'),
    ['/ts.js'],
    {
      stdio: ['ignore', 'inherit', 'pipe'],
      serviceName: 'ptah-ts-diagnostics',
      execArgv: ['--max-old-space-size=1024'],
    },
  );
  const receive = jest.fn();
  transport.on('message', receive);
  transport.postMessage({ id: 1 });
  expect(child.postMessage).toHaveBeenCalledWith({ id: 1 });
  child.emit('message', { id: 1, ok: true });
  expect(receive).toHaveBeenCalledWith({ id: 1, ok: true });
  const done = jest.fn();
  const termination = transport.terminate().then(done);
  await Promise.resolve();
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(done).not.toHaveBeenCalled();
  child.emit('exit', 0);
  await termination;
  expect(done).toHaveBeenCalledTimes(1);
});

it('forwards unexpected exits and distinguishes heap exhaustion from other fatal errors', () => {
  const { child, transport } = setup();
  const error = jest.fn();
  const exit = jest.fn();
  transport.on('error', error);
  transport.on('exit', exit);
  child.emit('error', 'FatalError', 'v8', '{"event":"Reached heap limit"}');
  expect(error.mock.calls[0][0].code).toBe('ERR_WORKER_OUT_OF_MEMORY');
  child.emit('error', 'FatalError', 'v8', 'sensitive report');
  expect(error).toHaveBeenCalledTimes(1);
  child.emit('exit', 7);
  expect(exit).toHaveBeenCalledWith(7);
});

it('recognizes a V8 heap abort split across stderr chunks', () => {
  const { child, transport } = setup();
  const error = jest.fn();
  transport.on('error', error);
  child.stderr.emit(
    'data',
    Buffer.from('FATAL ERROR: JavaScript heap out of '),
  );
  child.stderr.emit('data', Buffer.from('memory'));
  expect(error.mock.calls[0][0].code).toBe('ERR_WORKER_OUT_OF_MEMORY');
});

it('retries a rejected pre-spawn kill and releases listeners on exit', async () => {
  const { child, transport } = setup();
  child.kill.mockReturnValueOnce(false);
  const done = transport.terminate();
  expect(transport.terminate()).toBe(done);
  child.pid = 321;
  child.emit('spawn');
  expect(child.kill).toHaveBeenCalledTimes(2);
  child.emit('exit', 0);
  await done;
  await transport.terminate();
  expect(child.kill).toHaveBeenCalledTimes(2);
  expect(child.eventNames()).toEqual([]);
  expect(child.stderr.eventNames()).toEqual([]);
});

it('escalates a stuck child and bounds the wait even without an exit', async () => {
  jest.useFakeTimers();
  const kill = jest.spyOn(process, 'kill').mockReturnValue(true);
  const { child, transport } = setup();
  child.pid = 321;
  const done = transport.terminate();
  jest.advanceTimersByTime(4999);
  expect(kill).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(kill).toHaveBeenCalledWith(321, 'SIGKILL');
  jest.advanceTimersByTime(2000);
  await done;
  expect(child.eventNames()).toEqual([]);
  expect(jest.getTimerCount()).toBe(0);
});

it.each([0, 1, -1, Number.NaN, 1.5, process.pid])(
  'never escalates to the unsafe pid %s',
  async (pid) => {
    jest.useFakeTimers();
    const kill = jest.spyOn(process, 'kill').mockReturnValue(true);
    const { child, transport } = setup();
    child.pid = pid;
    const done = transport.terminate();
    jest.advanceTimersByTime(7000);
    await done;
    expect(kill).not.toHaveBeenCalled();
  },
);

it('bounds a failed spawn without signalling a missing pid', async () => {
  jest.useFakeTimers();
  const kill = jest.spyOn(process, 'kill').mockReturnValue(true);
  const { child, transport } = setup();
  child.kill.mockReturnValue(false);
  const done = transport.terminate();
  jest.advanceTimersByTime(7000);
  await done;
  expect(kill).not.toHaveBeenCalled();
  expect(child.listenerCount('spawn')).toBe(0);
});

it('reports late heap exhaustion once before exit, even across chunks', async () => {
  jest.useFakeTimers();
  const { child, transport } = setup();
  const events: unknown[] = [];
  transport.on('error', (error) => events.push(error));
  transport.on('exit', (code) => events.push(code));
  child.emit('exit', 134);
  expect(events).toEqual([]);
  child.stderr.emit('data', Buffer.from('Reached heap '));
  child.stderr.emit('data', Buffer.from('limit'));
  child.stderr.emit('data', Buffer.from('more'));
  child.stderr.emit('end');
  expect(events).toEqual([
    expect.objectContaining({ code: 'ERR_WORKER_OUT_OF_MEMORY' }),
    134,
  ]);
  await transport.terminate();
  expect(child.kill).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
  expect(child.stderr.eventNames()).toEqual([]);
});

it('reports an ordinary crash after the bounded stderr grace', () => {
  jest.useFakeTimers();
  const { child, transport } = setup();
  const exit = jest.fn();
  transport.on('exit', exit);
  child.emit('exit', 9);
  jest.advanceTimersByTime(200);
  expect(exit).toHaveBeenCalledWith(9);
  expect(child.eventNames()).toEqual([]);
});

it.each(['pipe', 'fatal'])('sanitizes a %s failure', (source) => {
  const { child, transport } = setup();
  const error = jest.fn();
  transport.on('error', error);
  if (source === 'pipe') child.stderr.emit('error', new Error('sensitive'));
  else child.emit('error', 'FatalError', 'v8', 'sensitive');
  expect(error.mock.calls[0][0].code).toBeUndefined();
  expect(error.mock.calls[0][0].message).not.toContain('sensitive');
  child.emit('exit', 1);
});

it('rejects a real pool run at the cap and waits for exit before respawning', async () => {
  // Use the pool directly so this test sees the rejection before provider formatting.
  const { TsDiagnosticsWorker } = jest.requireActual<
    typeof import('../../../../libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker')
  >(
    '../../../../libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker',
  );
  const pool = new TsDiagnosticsWorker();
  const first = makeChild();
  const second = makeChild();
  fork.mockReturnValueOnce(first as unknown as UtilityProcess);
  fork.mockReturnValueOnce(second as unknown as UtilityProcess);
  jest.mocked(existsSync).mockReturnValue(true);
  registerElectronDiagnosticsWorker(
    container.createChildContainer(),
    { warn: jest.fn() },
    '/bundle',
  );
  pool.setSpawner(install.mock.calls[0][0]);
  const request = {
    lane: 'scoped' as const,
    tsModulePath: '/ts.js',
    configPaths: [],
    normRoot: '/ws',
    platform: process.platform,
  };
  const run = pool.run(request);
  first.stderr.emit('data', Buffer.from('Reached heap limit'));
  await expect(run).rejects.toMatchObject({
    code: 'ERR_WORKER_OUT_OF_MEMORY',
    message: expect.stringContaining('memory limit of 1024 MB'),
  });
  const retry = pool.run(request);
  expect(fork).toHaveBeenCalledTimes(1);
  first.emit('exit', 134);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(fork).toHaveBeenCalledTimes(2);
  second.emit('message', {
    id: second.postMessage.mock.calls[0][0].id,
    ok: true,
    programCount: 1,
    collected: [],
    errors: [],
  });
  await expect(retry).resolves.toMatchObject({ programCount: 1 });
  const disposed = pool.dispose();
  second.emit('exit', 0);
  await disposed;
});
