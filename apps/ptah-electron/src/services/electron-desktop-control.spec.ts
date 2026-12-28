import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  BackendCapability,
  BackendResult,
  DesktopBackend,
  DesktopControlPort,
  DesktopOperation,
  DesktopPlatform,
  Result,
} from '@ptah-extension/desktop-control-contracts';
import {
  DESKTOP_OPERATIONS,
  DesktopControlService,
  NullDesktopBackend,
  formatUnsupportedReason,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import { createElectronDesktopControl } from './electron-desktop-control';

function createNullBackendWithOverrides(
  overrides: Partial<DesktopBackend>,
): DesktopBackend {
  const base = new NullDesktopBackend();
  return {
    getCapabilities: () => base.getCapabilities(),
    listMonitors: (session) => base.listMonitors(session),
    captureScreen: (session, monitor) => base.captureScreen(session, monitor),
    captureRegion: (session, monitor, region) =>
      base.captureRegion(session, monitor, region),
    movePointer: (session, params, monitors) =>
      base.movePointer(session, params, monitors),
    click: (session, params) => base.click(session, params),
    scroll: (session, params) => base.scroll(session, params),
    drag: (session, params, monitors) => base.drag(session, params, monitors),
    pressKeys: (session, params) => base.pressKeys(session, params),
    typeText: (session, params) => base.typeText(session, params),
    ...overrides,
  };
}

async function invokeDesktopOperation(
  port: DesktopControlPort,
  operation: DesktopOperation,
): Promise<Result<unknown>> {
  const session = toSessionHandle('electron-test-session');
  switch (operation) {
    case 'listMonitors':
      return port.listMonitors(session);
    case 'captureScreen':
      return port.captureScreen(session, { monitorId: 'm00000000' });
    case 'captureRegion':
      return port.captureRegion(session, {
        monitorId: 'm00000000',
        region: { x: 0, y: 0, width: 10, height: 10 },
      });
    case 'movePointer':
      return port.movePointer(session, { point: { x: 1, y: 2 } });
    case 'click':
      return port.click(session, { button: 'left', clickCount: 1 });
    case 'scroll':
      return port.scroll(session, { deltaX: 0, deltaY: 120 });
    case 'drag':
      return port.drag(session, {
        button: 'left',
        path: [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
      });
    case 'pressKeys':
      return port.pressKeys(session, { keys: ['Enter'] });
    case 'typeText':
      return port.typeText(session, { text: 'hello' });
  }
}

describe('ElectronDesktopControl', () => {
  it('uses the real DesktopControlService and imports nothing from electron', () => {
    const port = createElectronDesktopControl({ platform: 'linux' });
    expect(port).toBeInstanceOf(DesktopControlService);

    const source = fs.readFileSync(
      path.join(__dirname, 'electron-desktop-control.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]electron['"]/);
  });

  it('reports getCapabilities separately and maps each platform to nine non-blank no-backend reasons', async () => {
    const cases: ReadonlyArray<
      readonly [input: string, expected: DesktopPlatform]
    > = [
      ['linux', 'linux'],
      ['win32', 'win32'],
      ['darwin', 'darwin'],
      ['freebsd', 'other'],
    ];

    for (const [inputPlatform, expectedPlatform] of cases) {
      const port = createElectronDesktopControl({ platform: inputPlatform });
      const caps = await port.getCapabilities();

      expect(caps.platform).toBe(expectedPlatform);
      expect(Object.keys(caps.operations).sort()).toEqual(
        [...DESKTOP_OPERATIONS].sort(),
      );

      for (const op of DESKTOP_OPERATIONS) {
        const entry = caps.operations[op];
        expect(entry.supported).toBe(false);
        if (!entry.supported) {
          expect(entry.category).toBe('no-backend');
          expect(entry.reason.trim().length).toBeGreaterThan(0);
          expect(entry.reason).toContain(expectedPlatform);
        }
      }
    }
  });

  it('defaults platform when omitted', async () => {
    const port = createElectronDesktopControl();
    const caps = await port.getCapabilities();
    expect(['linux', 'win32', 'darwin', 'other']).toContain(caps.platform);
    expect(Object.keys(caps.operations)).toHaveLength(
      DESKTOP_OPERATIONS.length,
    );
  });

  it('returns unsupported with exact no-backend reason for every DesktopOperation under the default NullDesktopBackend', async () => {
    const port = createElectronDesktopControl({ platform: 'linux' });

    for (const op of DESKTOP_OPERATIONS) {
      const result = await invokeDesktopOperation(port, op);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('unsupported');
        expect(result.error.operation).toBe(op);
        expect(result.error.message).toBe(
          formatUnsupportedReason('no-backend', 'linux'),
        );
      }
    }
  });

  it('marks coordinate ops prerequisite-missing when listMonitors is unsupported and normalizes throwing getCapabilities', async () => {
    const partialBackend = createNullBackendWithOverrides({
      getCapabilities: async () => {
        const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
        for (const op of DESKTOP_OPERATIONS) {
          caps[op] = 'no-backend';
        }
        caps.captureScreen = true;
        caps.movePointer = true;
        return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
      },
    });

    const partialPort = createElectronDesktopControl({
      platform: 'linux',
      backend: partialBackend,
    });
    const partialCaps = await partialPort.getCapabilities();
    expect(partialCaps.operations.captureScreen).toEqual({
      supported: false,
      category: 'prerequisite-missing',
      reason: expect.stringContaining('linux'),
    });
    expect(partialCaps.operations.movePointer).toEqual({
      supported: false,
      category: 'prerequisite-missing',
      reason: expect.stringContaining('linux'),
    });

    const throwingCapsBackend = createNullBackendWithOverrides({
      getCapabilities: async () => {
        throw new Error('SECRET42');
      },
    });
    const failingPort = createElectronDesktopControl({
      platform: 'win32',
      backend: throwingCapsBackend,
    });
    const failedCaps = await failingPort.getCapabilities();
    expect(failedCaps.platform).toBe('win32');
    for (const op of DESKTOP_OPERATIONS) {
      const entry = failedCaps.operations[op];
      expect(entry.supported).toBe(false);
      if (!entry.supported) {
        expect(entry.category).toBe('backend-unavailable');
        expect(entry.reason).toContain('win32');
        expect(entry.reason).not.toContain('SECRET42');
      }
    }
  });

  it('logs only the operation name at warn on backend failure, redacts sentinels, and recovers on subsequent calls', async () => {
    const sentinel = 'SECRET42';
    const sentinelB64 = Buffer.from(sentinel, 'utf8').toString('base64');
    const warn = jest.fn();

    let shouldThrow = true;
    const flakyBackend = createNullBackendWithOverrides({
      getCapabilities: async () => {
        const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
        for (const op of DESKTOP_OPERATIONS) {
          caps[op] = 'no-backend';
        }
        caps.click = true;
        return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
      },
      click: async (): Promise<BackendResult<void>> => {
        if (shouldThrow) {
          const err = new Error(`${sentinel} ${sentinelB64}`);
          err.name = `Err_${sentinel}`;
          throw err;
        }
        return { ok: true, value: undefined };
      },
    });

    const port = createElectronDesktopControl({
      platform: 'linux',
      logger: { warn },
      backend: flakyBackend,
    });
    const session = toSessionHandle('session-recovery');

    const failed = await port.click(session, {
      button: 'left',
      clickCount: 1,
    });
    expect(failed).toEqual({
      ok: false,
      error: {
        code: 'backend-failure',
        operation: 'click',
        message: expect.any(String),
      },
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.any(String), {
      operation: 'click',
    });
    const loggedText = JSON.stringify(warn.mock.calls);
    expect(loggedText).not.toContain(sentinel);
    expect(loggedText).not.toContain(sentinelB64);

    shouldThrow = false;
    const recovered = await port.click(session, {
      button: 'left',
      clickCount: 1,
    });
    expect(recovered).toEqual({ ok: true, value: undefined });
  });

  it('consumes rejections from an async logger.warn and recovers on subsequent calls', async () => {
    const sentinel = 'SECRET42';
    const warn = jest.fn(async () => {
      throw new Error(`async-logger-${sentinel}`);
    });

    let shouldThrow = true;
    const flakyBackend = createNullBackendWithOverrides({
      getCapabilities: async () => {
        const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
        for (const op of DESKTOP_OPERATIONS) {
          caps[op] = 'no-backend';
        }
        caps.click = true;
        return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
      },
      click: async (): Promise<BackendResult<void>> => {
        if (shouldThrow) {
          throw new Error(`backend-${sentinel}`);
        }
        return { ok: true, value: undefined };
      },
    });

    const port = createElectronDesktopControl({
      platform: 'linux',
      logger: { warn },
      backend: flakyBackend,
    });
    const session = toSessionHandle('async-logger-recovery');

    const failed = await port.click(session, {
      button: 'left',
      clickCount: 1,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(failed).toEqual({
      ok: false,
      error: {
        code: 'backend-failure',
        operation: 'click',
        message: expect.any(String),
      },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.any(String), {
      operation: 'click',
    });

    shouldThrow = false;
    const recovered = await port.click(session, {
      button: 'left',
      clickCount: 1,
    });
    expect(recovered).toEqual({ ok: true, value: undefined });
  });
});
