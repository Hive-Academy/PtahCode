import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { Logger } from '@ptah-extension/vscode-core';
import { configureSandboxRuntime } from '@ptah-extension/vscode-lm-tools';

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
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (!resourcesPath) return undefined;
  const candidate = join(
    resourcesPath,
    'sandbox-runtime',
    platform === 'win32' ? 'node.exe' : 'node',
  );
  return exists(candidate) ? candidate : undefined;
}

/** Tell the code execution engine which runtime to try first. */
export function configureScriptRuntime(logger: Logger): void {
  configureSandboxRuntime({
    bundledPath: resolveBundledScriptRuntime(),
    warn: (message) => logger.warn(message),
  });
}
