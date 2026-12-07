import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS, type ClaudeCliDetector } from '@ptah-extension/agent-sdk';
import {
  addPathDirectories,
  CLI_AGENT_RUNTIME_TOKENS,
  CliInstallRunner,
  CliSignInLauncher,
  resolveCliPath,
  type CliDetectionService,
  type CliSetupDetectionDeps,
} from '@ptah-extension/cli-agent-runtime';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

/**
 * Guided CLI install and sign-in (TASK_2026_2421). Electron is the only host
 * that binds these, matching its `cliSetup: true` profile capability; the
 * collaborators resolve on first use, so registration order does not matter.
 */
export function registerElectronCliSetup(
  container: DependencyContainer,
  logger: Logger,
): void {
  const detection = (c: DependencyContainer): CliSetupDetectionDeps => ({
    cliDetection: c.resolve<CliDetectionService>(TOKENS.CLI_DETECTION_SERVICE),
    claudeDetector: c.resolve<ClaudeCliDetector>(SDK_TOKENS.SDK_CLI_DETECTOR),
  });

  container.register(CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new CliInstallRunner({
          spawner: c.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
          detection: detection(c),
          logger,
          addPathDirectories,
          resolveOnPath: resolveCliPath,
        }),
    ),
  });
  container.register(CLI_AGENT_RUNTIME_TOKENS.CLI_SIGN_IN_LAUNCHER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new CliSignInLauncher({
          spawner: c.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
          detection: detection(c),
          logger,
        }),
    ),
  });
}
