import { realpathSync } from 'node:fs';
import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  buildCodexAccountProbeProfile,
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  resolveCodexHome,
  type CodexRuntimeRegistrationPorts,
  type CodexSelectionSnapshotPort,
} from '@ptah-extension/codex-runtime';
import type { Logger } from '@ptah-extension/vscode-core';

/** Follows symlinks; a home that does not exist yet keeps its lexical path. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a missing home is valid before sign-in; its lexical path is its identity.
    return path;
  }
}

/**
 * The Codex home the account probe reads, by the `resolveCodexHome` rule of
 * `@ptah-extension/codex-runtime` (`CODEX_HOME`, else `~/.codex`), resolved
 * to its real path because the probe compares it with the home the App
 * Server verified.
 */
export function electronCodexAccountHome(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return realPath(resolveCodexHome(environment));
}

export function registerElectronCodexAccountProbe(
  container: DependencyContainer,
  logger: Logger,
): void {
  if (container.isRegistered(CodexAccountProbe)) return;
  container.register(CodexAccountProbe, {
    useFactory: instanceCachingFactory(() =>
      createAccountProbe(container, logger),
    ),
  });
}

/**
 * One account probe per container. Each probe starts a short-lived App
 * Server per read and closes it afterwards, so nothing outlives a read.
 */
export function electronCodexAccountProbe(
  container: DependencyContainer,
  logger: Logger,
): CodexAccountProbe {
  registerElectronCodexAccountProbe(container, logger);
  return container.resolve(CodexAccountProbe);
}

function createAccountProbe(
  container: DependencyContainer,
  logger: Logger,
): CodexAccountProbe {
  return CodexAccountProbe.forHost({
    spawner: container.resolve<CodexRuntimeRegistrationPorts['spawner']>(
      SDK_TOKENS.SDK_PROCESS_SPAWNER,
    ),
    executable: async () =>
      (
        await container
          .resolve<CodexSelectionSnapshotPort>(
            CODEX_RUNTIME_TOKENS.SelectionSnapshot,
          )
          .selectForOpen()
      ).selected,
    profileForHome: buildCodexAccountProbeProfile,
    logger: {
      debug: (message, metadata) => logger.debug(message, metadata),
      info: (message, metadata) => logger.info(message, metadata),
      warn: (message, metadata) => logger.warn(message, metadata),
      error: (message, metadata) => logger.error(message, metadata),
    },
  });
}
