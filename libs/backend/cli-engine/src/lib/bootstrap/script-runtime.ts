/**
 * Bundled script runtime for hosts that start the engine with `withEngine`.
 *
 * The Electron main process passes the path of its bundled runtime to the
 * engine itself. The packaged worker runs the engine in a separate process
 * (`ELECTRON_RUN_AS_NODE`), so it needs the same lookup here. A run from a
 * checkout has no bundled runtime and keeps the host runtime without a warning.
 */

import { lstatSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { configureSandboxRuntime } from '@ptah-extension/vscode-lm-tools';

const ARCHIVE_NAME = 'app.asar';

/** True only for a regular file. A link or a folder is not accepted. */
function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    // degradation-audit: reported - a path that cannot be read is not a
    // usable runtime; a packaged run warns when none is found.
    return false;
  }
}

/** Parent folder of the `app.asar` archive that holds `entry`, if any. */
function archiveParent(entry: string | undefined): string | undefined {
  if (!entry) return undefined;
  let current = dirname(entry);
  for (;;) {
    if (basename(current) === ARCHIVE_NAME) return dirname(current);
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export interface HostScriptRuntimeInput {
  /** `process.resourcesPath`. Electron does not set it in run-as-node mode. */
  readonly resourcesPath?: string | undefined;
  /** Path of the entry script (`process.argv[1]`). */
  readonly entry?: string | undefined;
  /** `process.defaultApp`: true for `electron .` in development. */
  readonly defaultApp?: boolean | undefined;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
}

export interface HostScriptRuntime {
  /** Path of the bundled runtime, when this run has one. */
  readonly bundledPath?: string | undefined;
  /** True when this run starts from an installed package. */
  readonly packaged: boolean;
}

/** Find the bundled runtime of a package, from the resources folder or the entry script. */
export function findHostScriptRuntime(
  input: HostScriptRuntimeInput = {},
): HostScriptRuntime {
  const info = process as NodeJS.Process & {
    resourcesPath?: string;
    defaultApp?: boolean;
  };
  const {
    resourcesPath = info.resourcesPath,
    entry = process.argv[1],
    defaultApp = info.defaultApp,
    platform = process.platform,
    exists = isRegularFile,
  } = input;
  // `electron .` in development has a resources folder without the runtime.
  const folder = defaultApp
    ? undefined
    : resourcesPath || archiveParent(entry && resolve(entry));
  if (!folder) return { packaged: false };
  // The probe starts the runtime from another folder: the path must be absolute.
  const candidate = join(
    resolve(folder),
    'sandbox-runtime',
    platform === 'win32' ? 'node.exe' : 'node',
  );
  return exists(candidate)
    ? { bundledPath: candidate, packaged: true }
    : { packaged: true };
}

/**
 * Tell the code execution engine which runtime to try first. It does nothing
 * for a run from a checkout. A packaged run without the runtime logs one
 * warning and keeps the host runtime.
 */
export function configureHostScriptRuntime(
  warn: (message: string) => void,
  input?: HostScriptRuntimeInput,
): void {
  const { bundledPath, packaged } = findHostScriptRuntime(input);
  if (!bundledPath) {
    if (packaged) {
      warn(
        'The bundled script runtime is missing from this app. The host runtime is used for execute_code.',
      );
    }
    return;
  }
  configureSandboxRuntime({ bundledPath, warn });
}
