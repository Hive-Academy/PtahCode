/**
 * Desktop control DI registration, desktop app only.
 *
 * Binds `DESKTOP_CAPABILITIES_TOKEN` to the Electron `DesktopControlPort`.
 * Performs no I/O during registration and degrades cleanly on failure.
 */

import type { DependencyContainer } from 'tsyringe';
import type { DesktopPlatform } from '@ptah-extension/desktop-control-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  DESKTOP_CAPABILITIES_TOKEN,
  type IDesktopCapabilities,
} from '@ptah-extension/vscode-lm-tools';
import { createElectronDesktopControl } from '../services/electron-desktop-control';

export function registerDesktopControl(
  container: DependencyContainer,
  logger: Logger,
  platform: NodeJS.Platform | DesktopPlatform | string = process.platform,
): void {
  try {
    const port = createElectronDesktopControl({ platform, logger });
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
