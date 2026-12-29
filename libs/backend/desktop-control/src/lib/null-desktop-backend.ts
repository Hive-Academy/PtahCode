import type {
  BackendCapability,
  BackendCapture,
  BackendMonitor,
  BackendResult,
  ClickParams,
  DesktopActiveWindow,
  DesktopBackend,
  DesktopOperation,
  DragParams,
  LogicalRect,
  MovePointerParams,
  PressKeysParams,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import { DESKTOP_OPERATIONS } from './operations';

function buildNoBackendCapabilities(): Readonly<
  Record<DesktopOperation, BackendCapability>
> {
  const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
  for (const op of DESKTOP_OPERATIONS) {
    caps[op] = 'no-backend';
  }
  return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
}

const NO_BACKEND_CAPABILITIES = buildNoBackendCapabilities();

/**
 * Fallback backend when no platform desktop-control implementation is wired.
 * Every capability is `no-backend` and every operation returns `unsupported`.
 */
export class NullDesktopBackend implements DesktopBackend {
  async getCapabilities(): Promise<
    Readonly<Record<DesktopOperation, BackendCapability>>
  > {
    return NO_BACKEND_CAPABILITIES;
  }

  async listMonitors(
    _session: SessionHandle,
  ): Promise<BackendResult<readonly BackendMonitor[]>> {
    return { ok: false, code: 'unsupported' };
  }

  async captureScreen(
    _session: SessionHandle,
    _monitor: BackendMonitor,
  ): Promise<BackendResult<BackendCapture>> {
    return { ok: false, code: 'unsupported' };
  }

  async captureRegion(
    _session: SessionHandle,
    _monitor: BackendMonitor,
    _region: LogicalRect,
  ): Promise<BackendResult<BackendCapture>> {
    return { ok: false, code: 'unsupported' };
  }

  async movePointer(
    _session: SessionHandle,
    _params: MovePointerParams,
    _monitors: readonly BackendMonitor[],
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async click(
    _session: SessionHandle,
    _params: ClickParams,
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async scroll(
    _session: SessionHandle,
    _params: ScrollParams,
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async drag(
    _session: SessionHandle,
    _params: DragParams,
    _monitors: readonly BackendMonitor[],
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async pressKeys(
    _session: SessionHandle,
    _params: PressKeysParams,
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async typeText(
    _session: SessionHandle,
    _params: TypeTextParams,
  ): Promise<BackendResult<void>> {
    return { ok: false, code: 'unsupported' };
  }

  async readActiveWindow(
    _signal?: AbortSignal,
  ): Promise<BackendResult<DesktopActiveWindow>> {
    return { ok: false, code: 'unsupported' };
  }

  async closeSession(_session: SessionHandle): Promise<BackendResult<void>> {
    return { ok: true, value: undefined };
  }

  async drainInput(
    _session: SessionHandle,
    _signal?: AbortSignal,
  ): Promise<BackendResult<void>> {
    return { ok: true, value: undefined };
  }
}
