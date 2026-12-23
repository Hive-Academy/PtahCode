import { lstatSync } from 'node:fs';
import { join } from 'node:path';

import type { Logger } from '@ptah-extension/vscode-core';
import { configureSandboxRuntime } from '@ptah-extension/vscode-lm-tools';

/** True only for a regular file. A link or a folder is not accepted. */
function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    // degradation-audit: reported - a path that cannot be read is not a
    // usable runtime; the packaged-app check warns when none is found.
    return false;
  }
}

/**
 * Path of the runtime bundled for script execution, or `undefined` when this
 * run has none (for example an unpackaged development run). Computed at each
 * start: the folder of a packaged app can change between runs.
 */
export function resolveBundledScriptRuntime(
  resourcesPath: string | undefined = (
    process as NodeJS.Process & { resourcesPath?: string }
  ).resourcesPath,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = isRegularFile,
): string | undefined {
  if (!resourcesPath) return undefined;
  const candidate = join(
    resourcesPath,
    'sandbox-runtime',
    platform === 'win32' ? 'node.exe' : 'node',
  );
  return exists(candidate) ? candidate : undefined;
}

/** True when the app runs from a package (not from `electron .` in development). */
function isPackagedRun(): boolean {
  const info = process as NodeJS.Process & {
    defaultApp?: boolean;
    resourcesPath?: string;
  };
  return Boolean(info.resourcesPath) && !info.defaultApp;
}

/** Tell the code execution engine which runtime to try first. */
export function configureScriptRuntime(logger: Logger): void {
  const bundledPath = resolveBundledScriptRuntime();
  // A packaged app always ships the runtime: tell the user when it is gone.
  if (!bundledPath && isPackagedRun()) {
    logger.warn(
      'The bundled script runtime is missing from this app. The host runtime is used for execute_code.',
    );
  }
  configureSandboxRuntime({
    bundledPath,
    warn: (message) => logger.warn(message),
  });
}
