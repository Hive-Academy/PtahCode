import { EventEmitter } from 'node:events';

function loadEntry(args: string[], withPort = true) {
  const argv = process.argv;
  const port = Object.assign(new EventEmitter(), { postMessage: jest.fn() });
  const original = Object.getOwnPropertyDescriptor(process, 'parentPort');
  Object.defineProperty(process, 'parentPort', {
    configurable: true,
    value: withPort ? port : undefined,
  });
  process.argv = ['node', 'entry', ...args];
  try {
    jest.isolateModules(() => {
      jest.requireActual('./ts-diagnostics-worker-entry');
    });
    return port;
  } finally {
    process.argv = argv;
    if (original) Object.defineProperty(process, 'parentPort', original);
    else Reflect.deleteProperty(process, 'parentPort');
  }
}

it('requires both a parent port and a compiler argument', () => {
  const guard = 'Missing TypeScript diagnostics worker startup arguments';
  expect(() => loadEntry([])).toThrow(guard);
  expect(() => loadEntry([''])).toThrow(guard);
  expect(() => loadEntry(['/ts.js'], false)).toThrow(guard);
});

it('unwraps Electron messages and ignores trailing flags', () => {
  const port = loadEntry([require.resolve('typescript'), '--extra']);
  port.emit('message', {
    data: { id: 42, configPaths: [], normRoot: '/ws', platform: 'linux' },
  });
  expect(port.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 42,
      ok: true,
      collected: [],
      errors: [],
      programCount: 0,
      heapUsedMb: expect.any(Number),
    }),
  );
});
