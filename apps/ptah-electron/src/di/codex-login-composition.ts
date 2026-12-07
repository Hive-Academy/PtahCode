import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexLoginService,
  CodexReadinessReader,
  type ICodexAuthService,
} from '@ptah-extension/auth-providers';
import {
  CODEX_MIN_SUPPORTED_VERSION,
  CODEX_RUNTIME_TOKENS,
  CodexAccountLoginClient,
  CodexExecutableUnavailableError,
  type CodexSelectionSnapshotPort,
} from '@ptah-extension/codex-runtime';
import {
  PLATFORM_TOKENS,
  type IProcessSpawner,
  type IUserInteraction,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  electronCodexAccountHome,
  electronCodexAccountProbe,
  registerElectronCodexAccountProbe,
} from './codex-account-probe-composition';

export const CODEX_SIGN_IN_QUIT_HANDLE = Symbol.for('CodexSignInQuitHandle');
export interface CodexSignInQuitHandle {
  isActive(): boolean;
  stop(): Promise<void>;
}

/** Electron owns the login process; selecting its executable happens only on use. */
export function registerElectronCodexReadinessAndLogin(
  container: DependencyContainer,
  logger: Logger,
): void {
  registerElectronCodexAccountProbe(container, logger);
  let created: CodexLoginService | undefined;
  let readiness: CodexReadinessReader | undefined;
  container.register<CodexSignInQuitHandle>(CODEX_SIGN_IN_QUIT_HANDLE, {
    useValue: {
      isActive: () => created?.isActive() ?? false,
      stop: () => created?.dispose() ?? Promise.resolve(),
    },
  });
  const selection = () => {
    if (!container.isRegistered(CODEX_RUNTIME_TOKENS.SelectionSnapshot, true)) {
      throw new CodexExecutableUnavailableError(CODEX_MIN_SUPPORTED_VERSION);
    }
    return container
      .resolve<CodexSelectionSnapshotPort>(
        CODEX_RUNTIME_TOKENS.SelectionSnapshot,
      )
      .selectForOpen();
  };

  container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_LOGIN, {
    useFactory: instanceCachingFactory((c) => {
      const apiKeyLogin = CodexAccountLoginClient.forHost({
        spawner: c.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
        executable: async () => (await selection()).selected,
      });
      created = new CodexLoginService({
        selection,
        codexAuth: c.resolve<ICodexAuthService>(
          AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH,
        ),
        onSignedIn: (codexHome) => {
          electronCodexAccountProbe(container, logger).accountUpdated(
            electronCodexAccountHome({ CODEX_HOME: codexHome }),
          );
          readiness?.clearCache();
        },
        spawner: c.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
        userInteraction: c.resolve<IUserInteraction>(
          PLATFORM_TOKENS.USER_INTERACTION,
        ),
        logger,
        apiKeyLogin,
      });
      return created;
    }),
  });
  container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_READINESS, {
    useFactory: instanceCachingFactory((c) => {
      readiness = new CodexReadinessReader(
        selection,
        c.resolve<ICodexAuthService>(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH),
        logger,
        undefined,
        (options) =>
          electronCodexAccountProbe(container, logger).probe(
            electronCodexAccountHome(),
            options,
          ),
      );
      return readiness;
    }),
  });
}
