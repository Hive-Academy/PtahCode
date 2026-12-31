import type {
  CaptureRegionParams,
  CaptureResult,
  CaptureScreenParams,
  ClickParams,
  DesktopCapabilities,
  DesktopControlPort,
  DesktopOperation,
  DragParams,
  MonitorInfo,
  MovePointerParams,
  PressKeysParams,
  Result,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import { createDesktopError } from './messages';

/**
 * Checks the capability of an operation before the grant gate. Thus a host
 * without a backend answers `unsupported` instead of a grant refusal.
 */
export class CapabilityFirstDesktopPort implements DesktopControlPort {
  constructor(private readonly port: DesktopControlPort) {}

  getCapabilities(): Promise<DesktopCapabilities> {
    return this.port.getCapabilities();
  }

  listMonitors(
    session: SessionHandle,
  ): Promise<Result<readonly MonitorInfo[]>> {
    return this.run('listMonitors', () => this.port.listMonitors(session));
  }

  captureScreen(
    session: SessionHandle,
    params: CaptureScreenParams,
  ): Promise<Result<CaptureResult>> {
    return this.run('captureScreen', () =>
      this.port.captureScreen(session, params),
    );
  }

  captureRegion(
    session: SessionHandle,
    params: CaptureRegionParams,
  ): Promise<Result<CaptureResult>> {
    return this.run('captureRegion', () =>
      this.port.captureRegion(session, params),
    );
  }

  movePointer(
    session: SessionHandle,
    params: MovePointerParams,
  ): Promise<Result<void>> {
    return this.run('movePointer', () =>
      this.port.movePointer(session, params),
    );
  }

  click(session: SessionHandle, params: ClickParams): Promise<Result<void>> {
    return this.run('click', () => this.port.click(session, params));
  }

  scroll(session: SessionHandle, params: ScrollParams): Promise<Result<void>> {
    return this.run('scroll', () => this.port.scroll(session, params));
  }

  drag(session: SessionHandle, params: DragParams): Promise<Result<void>> {
    return this.run('drag', () => this.port.drag(session, params));
  }

  pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
  ): Promise<Result<void>> {
    return this.run('pressKeys', () => this.port.pressKeys(session, params));
  }

  typeText(
    session: SessionHandle,
    params: TypeTextParams,
  ): Promise<Result<void>> {
    return this.run('typeText', () => this.port.typeText(session, params));
  }

  private async run<T>(
    operation: DesktopOperation,
    call: () => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const { operations, platform } = await this.port.getCapabilities();
    const capability = operations[operation];
    if (!capability.supported) {
      return {
        ok: false,
        error: createDesktopError(
          'unsupported',
          operation,
          capability.category,
          platform,
        ),
      };
    }
    return call();
  }
}
