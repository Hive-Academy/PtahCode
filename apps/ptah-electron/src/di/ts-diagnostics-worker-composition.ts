import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import electron, { type UtilityProcess } from 'electron';
import type { DependencyContainer } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import { TypeScriptDiagnosticsProvider } from '@ptah-extension/workspace-intelligence';
import { isSignalablePid } from './safe-pid';

type Spawner = Parameters<
  typeof TypeScriptDiagnosticsProvider.installWorkerSpawner
>[0];

const HEAP_FAILURE = /out of memory|heap limit|FatalProcessOutOfMemory/i;
const STDERR_GRACE_MS = 200;
const KILL_AFTER_MS = 5000;
const EXIT_GRACE_MS = 2000;

class DiagnosticsProcess extends EventEmitter {
  private readonly stderr: UtilityProcess['stderr'];
  private stderrClosed: boolean;
  private tail = '';
  private exitCode?: number;
  private stopping = false;
  private failed = false;
  private timer?: NodeJS.Timeout;
  private resolveExit!: () => void;
  private readonly exited = new Promise<void>((resolve) => {
    this.resolveExit = resolve;
  });

  constructor(private readonly child: UtilityProcess) {
    super();
    this.stderr = child.stderr;
    this.stderrClosed = !this.stderr;
    child.once('exit', this.onExit);
    child.on('message', this.onMessage);
    child.on('error', this.onFatal);
    this.stderr?.on('data', this.onData);
    this.stderr?.on('error', this.onPipeError);
    this.stderr?.once('end', this.onDrain);
    this.stderr?.once('close', this.onDrain);
  }

  private readonly onMessage = (message: unknown): void => {
    this.emit('message', message);
  };

  private readonly onFatal = (
    _type: string,
    location: string,
    report: string,
  ): void => {
    // Never forward diagnostic reports, which can contain environment secrets.
    this.fail(HEAP_FAILURE.test(location) || HEAP_FAILURE.test(report));
  };

  private readonly onData = (chunk: Buffer): void => {
    const text = this.tail + chunk.toString();
    this.tail = text.slice(-128);
    if (HEAP_FAILURE.test(text)) this.fail(true);
  };

  private readonly onPipeError = (): void => {
    this.fail(false);
    this.onDrain();
  };

  private readonly onDrain = (): void => {
    this.stderrClosed = true;
    if (this.exitCode !== undefined) this.finish();
  };

  private readonly onExit = (code: number): void => {
    this.exitCode = code;
    // Chromium exit notification can beat V8's last bytes on the stderr pipe.
    if (!this.stopping && !this.failed && !this.stderrClosed) {
      this.timer = setTimeout(() => this.finish(), STDERR_GRACE_MS);
      this.timer.unref();
      return;
    }
    this.finish();
  };

  private finish(): void {
    clearTimeout(this.timer);
    this.stopping = true;
    this.child.off('spawn', this.requestKill);
    this.child.off('exit', this.onExit);
    this.child.off('message', this.onMessage);
    this.child.off('error', this.onFatal);
    this.stderr?.off('data', this.onData);
    this.stderr?.off('error', this.onPipeError);
    this.stderr?.off('end', this.onDrain);
    this.stderr?.off('close', this.onDrain);
    this.resolveExit();
    if (this.exitCode !== undefined) this.emit('exit', this.exitCode);
  }

  private fail(outOfMemory: boolean): void {
    if (this.stopping || this.failed) return;
    this.failed = true;
    const error = new Error('TypeScript diagnostics process failed');
    if (outOfMemory) {
      Object.assign(error, { code: 'ERR_WORKER_OUT_OF_MEMORY' });
    }
    this.emit('error', error);
  }

  postMessage(message: unknown): void {
    this.child.postMessage(message);
  }

  private readonly requestKill = (): void => {
    try {
      if (
        !this.child.kill() &&
        this.child.pid === undefined &&
        this.exitCode === undefined
      ) {
        this.child.once('spawn', this.requestKill);
      }
    } catch {
      // Escalation below still runs if Electron could not signal the process.
    }
  };

  terminate(): Promise<void> {
    if (this.stopping || this.exitCode !== undefined) return this.exited;
    this.stopping = true;
    this.timer = setTimeout(() => {
      // A missing exit event must never permanently block lane admission.
      this.timer = setTimeout(() => this.finish(), EXIT_GRACE_MS);
      this.timer.unref();
      const pid = this.child.pid;
      if (isSignalablePid(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // The OS may have reaped it before Electron delivered exit.
        }
      }
    }, KILL_AFTER_MS);
    this.timer.unref();
    this.requestKill();
    return this.exited;
  }
}

export function registerElectronDiagnosticsWorker(
  container: DependencyContainer,
  logger: Pick<Logger, 'warn'>,
  bundleDir: string,
): void {
  const file = join(bundleDir, 'ts-diagnostics-worker.mjs');
  if (!existsSync(file)) {
    logger.warn(
      '[Electron DI] TypeScript worker bundle missing, using threads',
      {
        file,
      },
    );
    return;
  }

  const token = TypeScriptDiagnosticsProvider.WORKER_SPAWNER;
  container.register<Spawner>(token, {
    useValue: (tsModulePath, memoryLimitMb) =>
      new DiagnosticsProcess(
        electron.utilityProcess.fork(file, [tsModulePath], {
          stdio: ['ignore', 'inherit', 'pipe'],
          serviceName: 'ptah-ts-diagnostics',
          execArgv: [`--max-old-space-size=${memoryLimitMb}`],
        }),
      ),
  });
  TypeScriptDiagnosticsProvider.installWorkerSpawner(
    container.resolve<Spawner>(token),
  );
}
