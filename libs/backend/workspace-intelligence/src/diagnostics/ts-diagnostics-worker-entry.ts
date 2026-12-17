import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import { TS_DIAGNOSTICS_BODY } from './ts-diagnostics-worker-source';

// Electron wraps the payload in a MessageEvent. Keep Electron types out of
// the shared library and expose the same port shape as worker_threads.
interface UtilityPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const { parentPort } = process as NodeJS.Process & { parentPort: UtilityPort };
const tsModulePath = process.argv[2];
if (!parentPort || !tsModulePath) {
  throw new Error('Missing TypeScript diagnostics worker startup arguments');
}

// Compile only the bundled program. The compiler path stays a data argument.
const start = compileFunction(TS_DIAGNOSTICS_BODY, [
  'require',
  'parentPort',
  'workerData',
]);
start(
  createRequire(tsModulePath),
  {
    on(event: 'message', receive: (data: unknown) => void) {
      parentPort.on(event, ({ data }) => receive(data));
    },
    postMessage(message: unknown) {
      parentPort.postMessage(message);
    },
  },
  { tsModulePath },
);
