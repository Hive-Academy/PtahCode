/**
 * Desktop Namespace Builder
 *
 * Host-neutral desktop control integration for AI agent access.
 * Delegates to a platform `DesktopControlPort` when provided, or falls back
 * to `DesktopControlService` backed by `NullDesktopBackend` behind a closed
 * grant gate.
 */
import type {
  DesktopControlPort,
  DesktopPlatform,
} from '@ptah-extension/desktop-control-contracts';
import {
  CapabilityFirstDesktopPort,
  DesktopControlService,
  DesktopGrantService,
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
 * A host without a desktop port gets the null backend behind a gate that no
 * grant can open: the arbiter has no approval guard, and nobody asks it.
 */
function buildFallbackPort(): DesktopControlPort {
  const backend = new NullDesktopBackend();
  const auditLog = { append: () => Promise.resolve() };
  const closed = new DesktopGrantService({
    backend,
    auditLog,
    approvalGuardProbe: { isReady: () => false },
  });
  return new CapabilityFirstDesktopPort(
    new DesktopControlService(backend, resolveHostPlatform(), closed.asGate(), {
      auditLog,
      getSessionGeneration: (session) => closed.getSessionGeneration(session),
    }),
  );
}

/**
 * Build the `ptah.desktop` namespace as a plain object literal.
 * Returns a class-free surface delegating to the resolved `DesktopControlPort`.
 */
export function buildDesktopNamespace(
  deps: DesktopNamespaceDependencies = {},
): DesktopNamespace {
  const port: DesktopControlPort = deps.capabilities ?? buildFallbackPort();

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
