/**
 * Real browser profiles for agents, desktop app only.
 *
 * The profiles, their downloads and the audit log are in the user data
 * directory of the app, outside every workspace. The policy is in
 * `~/.ptah/settings.json` and works only as far as the user confirmed it in
 * the settings screen (the confirmation is protected by the OS keyring).
 */

import type { DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type HostAttentionCoordinator,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
  type ISessionSpawner,
} from '@ptah-extension/cli-agent-runtime';
import {
  PLATFORM_TOKENS,
  type IPlatformInfo,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import type { ElectronWorkspaceProvider } from '@ptah-extension/platform-electron';
import {
  BROWSER_PROFILE_ADMIN_TOKEN,
  type IBrowserProfileAdmin,
} from '@ptah-extension/rpc-handlers';
import {
  TOKENS,
  type Logger,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  BROWSER_PROFILE_HOST_TOKEN,
  BrowserApprovalCard,
  BrowserProfileRuntime,
  ChromeLauncherBrowserCapabilities,
  type PermissionPromptService,
} from '@ptah-extension/vscode-lm-tools';
import { resolveSystemProxy } from './browser-system-proxy';

/**
 * Binds the runtime for the browser tools and for `browserProfile:*`. Creating
 * it starts nothing: no timer, no file watcher and no browser.
 */
export function registerBrowserProfileHost(
  container: DependencyContainer,
  logger: Logger,
  recordingDir: () => string,
): void {
  const { fileSettings } = container.resolve<ElectronWorkspaceProvider>(
    PLATFORM_TOKENS.WORKSPACE_PROVIDER,
  );
  const { globalStoragePath } = container.resolve<IPlatformInfo>(
    PLATFORM_TOKENS.PLATFORM_INFO,
  );
  const runtime = new BrowserProfileRuntime({
    createBrowser: () =>
      new ChromeLauncherBrowserCapabilities(recordingDir, resolveSystemProxy),
    userDataDir: globalStoragePath,
    readSettingsFile: () => fileSettings.readFileImage(),
    writeSettings: (entries) => fileSettings.setMany(entries),
    watchSettings: (listener) => fileSettings.watchAll(listener),
    secrets: container.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE),
    isChildSession: (sessionId) => {
      // Without this check tsyringe would build an empty registry, which
      // reports every child as a main session.
      if (!container.isRegistered(SessionChildRegistry, true)) {
        throw new Error('The registry of child sessions is not available.');
      }
      if (container.resolve(SessionChildRegistry).isChild(sessionId)) {
        return true;
      }
      // After a restart the registry is empty. The spawner also reads the
      // restored limit of a resumed child and the tab and SDK id mapping.
      return (
        container.isRegistered(
          CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
          true,
        ) &&
        container
          .resolve<ISessionSpawner>(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER)
          .isChildSession(sessionId)
      );
    },
    approval: new BrowserApprovalCard({
      permissionPrompts: container.resolve<PermissionPromptService>(
        TOKENS.PERMISSION_PROMPT_SERVICE,
      ),
      webviewManager: {
        sendMessage: (viewType, type, payload) =>
          container.isRegistered(TOKENS.WEBVIEW_MANAGER, true)
            ? container
                .resolve<WebviewManager>(TOKENS.WEBVIEW_MANAGER)
                .sendMessage(viewType, type, payload)
            : undefined,
      },
      hostAttention: {
        resolve: (key, generation) => {
          if (
            container.isRegistered(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, true)
          ) {
            container
              .resolve<HostAttentionCoordinator>(
                SDK_TOKENS.HOST_ATTENTION_COORDINATOR,
              )
              .resolve(key, generation);
          }
        },
      },
    }),
    logger,
  });
  container.register(BROWSER_PROFILE_HOST_TOKEN, { useValue: runtime });
  container.register<IBrowserProfileAdmin>(BROWSER_PROFILE_ADMIN_TOKEN, {
    useValue: runtime.admin,
  });
}

/** Applies the present policy and watches it. Never throws. */
export async function startBrowserProfileHost(
  container: DependencyContainer,
): Promise<void> {
  if (!container.isRegistered(BROWSER_PROFILE_HOST_TOKEN, true)) return;
  try {
    await container
      .resolve<BrowserProfileRuntime>(BROWSER_PROFILE_HOST_TOKEN)
      .start();
  } catch (error: unknown) {
    // degradation-audit: reported - each browser call reads the policy again,
    // so a missing watcher only delays the close of an open browser.
    container
      .resolve<Logger>(TOKENS.LOGGER)
      .warn(
        `[browser-profile] The policy is not watched: ${error instanceof Error ? error.message : String(error)}`,
      );
  }
}
