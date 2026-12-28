/**
 * Electron Desktop Control Adapter
 *
 * Host adapter for `DesktopControlPort`. In P1 every platform uses
 * `NullDesktopBackend` (all nine operations report `no-backend` with a fixed,
 * platform-named reason). P3 plugs platform-specific backends (starting with
 * Wayland on Linux). Imports nothing from `electron`.
 */

import type {
  DesktopBackend,
  DesktopControlPort,
  DesktopOperation,
  DesktopPlatform,
} from '@ptah-extension/desktop-control-contracts';
import {
  DesktopControlService,
  NullDesktopBackend,
  normalizePlatform,
} from '@ptah-extension/desktop-control';
import type { Logger } from '@ptah-extension/vscode-core';

export interface ElectronDesktopControlOptions {
  readonly platform?: NodeJS.Platform | DesktopPlatform | string;
  readonly logger?: Pick<Logger, 'warn'>;
  readonly backend?: DesktopBackend;
}

/**
 * Maps a Node `process.platform` value into the closed `DesktopPlatform` union.
 */
export function mapDesktopPlatform(platform: string): DesktopPlatform {
  if (platform === 'linux' || platform === 'win32' || platform === 'darwin') {
    return normalizePlatform(platform);
  }
  return 'other';
}

function selectDesktopBackend(_platform: DesktopPlatform): DesktopBackend {
  // P1 has no live capture or input backend on any platform.
  // P3 plugs the Wayland backend here for 'linux'.
  return new NullDesktopBackend();
}

/**
 * Creates the Electron `DesktopControlPort` wrapped with host capability and
 * parameter validation.
 */
export function createElectronDesktopControl(
  options: ElectronDesktopControlOptions = {},
): DesktopControlPort {
  const desktopPlatform = mapDesktopPlatform(
    options.platform ?? process.platform,
  );
  const backend = options.backend ?? selectDesktopBackend(desktopPlatform);
  const { logger } = options;

  const onBackendFailure = logger
    ? (operation: DesktopOperation): void => {
        logger.warn(
          '[ElectronDesktopControl] Desktop backend operation failed',
          { operation },
        );
      }
    : undefined;

  return new DesktopControlService(backend, desktopPlatform, onBackendFailure);
}
