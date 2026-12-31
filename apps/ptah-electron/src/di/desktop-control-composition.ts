/**
 * Desktop control DI registration, desktop app only.
 *
 * Binds `DESKTOP_CAPABILITIES_TOKEN` to the Electron desktop port: the grant
 * arbiter with the process-wide approval guard as its probe and the audit log
 * as its writer. Performs no I/O during registration. Nothing asks the user
 * for consent, so no grant can exist and each operation is refused. On a
 * failure nothing is bound, and the MCP builder uses its closed fallback port.
 */

import * as path from 'node:path';
import { app } from 'electron';
import type { DependencyContainer } from 'tsyringe';
import { bindCodexSpawnGate } from '@ptah-extension/codex-runtime';
import { DesktopAuditLog } from '@ptah-extension/desktop-control';
import type { DesktopPlatform } from '@ptah-extension/desktop-control-contracts';
import {
  PLATFORM_TOKENS,
  type IPlatformInfo,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  type IDesktopCapabilities,
} from '@ptah-extension/vscode-lm-tools';
import { createElectronDesktopControl } from '../services/electron-desktop-control';

/** Unbinds the Codex spawn gate of the host. Set by `registerDesktopControl`. */
let releaseSpawnGate: (() => void) | undefined;

/** Teardown of the host: the Codex spawn gate stops checking. Safe to call twice. */
export function releaseDesktopControlSpawnGate(): void {
  releaseSpawnGate?.();
  releaseSpawnGate = undefined;
}

export function registerDesktopControl(
  container: DependencyContainer,
  logger: Logger,
  platform: NodeJS.Platform | DesktopPlatform | string = process.platform,
): void {
  try {
    const workspace = container.resolve<IWorkspaceProvider>(
      PLATFORM_TOKENS.WORKSPACE_PROVIDER,
    );
    const { extensionPath } = container.resolve<IPlatformInfo>(
      PLATFORM_TOKENS.PLATFORM_INFO,
    );
    const { port } = createElectronDesktopControl({
      platform,
      logger,
      approvalGuard: desktopApprovalGuard,
      auditLog: new DesktopAuditLog({
        logsDir: path.join(app.getPath('logs'), 'desktop-control'),
        // The code folder of the app is always there, also with no open folder.
        // An agent must not own the log, so an open parent folder is refused.
        // Folders are restored or added after this setup: read them each time.
        forbiddenRoots: () => [
          extensionPath,
          ...workspace.getWorkspaceFolders(),
        ],
      }),
    });
    // No Codex App Server process starts while a grant is active. The class
    // is the one of a spawn, as for the other lane launches. The covered
    // spawns are listed in `codex-spawn-gate.ts` in the Codex runtime.
    releaseDesktopControlSpawnGate();
    releaseSpawnGate = bindCodexSpawnGate(() =>
      desktopApprovalGuard.assertAtLaunch('ptah_agent_spawn'),
    );
    // `quit` follows the last `will-quit`: a quit that waits for lanes to stop
    // still runs spawns, and the gate must hold until then.
    app.once('quit', releaseDesktopControlSpawnGate);
    container.register<IDesktopCapabilities>(DESKTOP_CAPABILITIES_TOKEN, {
      useValue: port,
    });
  } catch (error: unknown) {
    // degradation-audit: reported - without the host registration the MCP
    // builder falls back to the null desktop backend (every operation unsupported).
    logger.error(
      '[Electron DI] Desktop control registration failed (non-fatal)',
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}
