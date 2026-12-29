/**
 * Desktop Namespace Builder
 *
 * Host-neutral desktop control integration for AI agent access.
 * Delegates to a platform `DesktopControlPort` when provided, or falls back
 * to `DesktopControlService` backed by `NullDesktopBackend`.
 */
import type {
  DesktopControlPort,
  DesktopPlatform,
} from '@ptah-extension/desktop-control-contracts';
import {
  DesktopControlService,
  NullDesktopBackend,
  normalizePlatform,
} from '@ptah-extension/desktop-control';

export type IDesktopCapabilities = DesktopControlPort;
export type DesktopNamespace = DesktopControlPort;

export interface DesktopNamespaceDependencies {
  readonly capabilities?: IDesktopCapabilities;
}

function resolveHostPlatform(): DesktopPlatform {
  const raw = process.platform;
  if (raw === 'linux' || raw === 'win32' || raw === 'darwin') {
    return normalizePlatform(raw);
  }
  return 'other';
}

/**
 * Build the `ptah.desktop` namespace as a plain object literal.
 * Returns a class-free surface delegating to the resolved `DesktopControlPort`.
 */
export function buildDesktopNamespace(
  deps: DesktopNamespaceDependencies = {},
): DesktopNamespace {
  const port: DesktopControlPort =
    deps.capabilities ??
    new DesktopControlService(new NullDesktopBackend(), resolveHostPlatform());

  return {
    getCapabilities: () => port.getCapabilities(),
    listMonitors: (session) => port.listMonitors(session),
    captureScreen: (session, params) => port.captureScreen(session, params),
    captureRegion: (session, params) => port.captureRegion(session, params),
    movePointer: (session, params) => port.movePointer(session, params),
    click: (session, params) => port.click(session, params),
    scroll: (session, params) => port.scroll(session, params),
    drag: (session, params) => port.drag(session, params),
    pressKeys: (session, params) => port.pressKeys(session, params),
    typeText: (session, params) => port.typeText(session, params),
  };
}
