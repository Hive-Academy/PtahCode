import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import { registerSdkServices } from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { NativeWindowsJobAssigner } from '@ptah-extension/windows-job-native';

/** Packaged CLI resource, repository bundle, or direct source execution. */
export function resolveCliWindowsJobBinaryPath(
  appPath: string,
  bundleDir = __dirname,
  exists: (file: string) => boolean = existsSync,
): string {
  const packed = join(appPath, 'windows-job', 'windows_job.node');
  if (exists(packed)) return packed;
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
