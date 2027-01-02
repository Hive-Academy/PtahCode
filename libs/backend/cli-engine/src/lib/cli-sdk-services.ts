import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import { registerSdkServices } from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { NativeWindowsJobAssigner } from '@ptah-extension/windows-job-native';

/** Electron sets it, also under ELECTRON_RUN_AS_NODE; plain Node does not. */
function electronResourcesPath(): string | undefined {
  return 'resourcesPath' in process && typeof process.resourcesPath === 'string'
    ? process.resourcesPath
    : undefined;
}

/**
 * Packaged resource, repository bundle, or direct source execution.
 *
 * In a packaged desktop install worker-host.mjs runs from
 * `resources/app.asar`, so appPath is the archive. electron-builder places
 * the binary beside it as `resources/windows-job/windows_job.node`
 * (electron-builder.yml `win.extraResources`).
 */
export function resolveCliWindowsJobBinaryPath(
  appPath: string,
  bundleDir = __dirname,
  exists: (file: string) => boolean = existsSync,
  resourcesPath: string | undefined = electronResourcesPath(),
): string {
  const resourceDirs = [
    appPath,
    ...(appPath.endsWith('.asar') ? [dirname(appPath)] : []),
    ...(resourcesPath ? [resourcesPath] : []),
  ];
  for (const dir of resourceDirs) {
    const packed = join(dir, 'windows-job', 'windows_job.node');
    if (exists(packed)) return packed;
  }
  const source = resolve(
    bundleDir,
    '../../../windows-job-native/build/Release/windows_job.node',
  );
  if (exists(source)) return source;
  // CLI/TUI bundles share dist/apps/ptah-cli. Missing binaries are reported by
  // the spawner's existing job-assignment degradation path when jobs are enabled.
  return resolve(
    appPath,
    '../../../libs/backend/windows-job-native/build/Release/windows_job.node',
  );
}

export function registerCliSdkServices(
  container: DependencyContainer,
  logger: Logger,
  appPath: string,
  workspace: IWorkspaceProvider,
): void {
  const binaryPath = resolveCliWindowsJobBinaryPath(appPath);
  const load = createRequire(__filename);
  const assigner = new NativeWindowsJobAssigner(() => load(binaryPath));
  container.register(PLATFORM_TOKENS.WINDOWS_JOB_ASSIGNER, {
    useValue: assigner,
  });
  registerSdkServices(container, logger, {
    windowsJobs: {
      assigner,
      binaryPath,
      setting: () =>
        workspace.getConfiguration<boolean>(
          'ptah',
          'agentOrchestration.windowsJobs',
        ) === true,
    },
  });
}
