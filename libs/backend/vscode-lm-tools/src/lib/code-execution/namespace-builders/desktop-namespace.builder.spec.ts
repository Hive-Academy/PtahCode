import type {
  DesktopBackend,
  DesktopCapabilities,
  DesktopControlPort,
  DesktopOperation,
  MonitorInfo,
  Result,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  DESKTOP_OPERATIONS,
  DesktopControlService,
  DesktopGrantService,
  NullDesktopBackend,
  deriveMonitorId,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import { buildDesktopNamespace } from './desktop-namespace.builder';

/** The service with a grant of both classes for `session`, on fakes only. */
function createGrantedService(
  backend: DesktopBackend,
  session: SessionHandle,
  onBackendFailure?: (operation: DesktopOperation) => unknown,
): DesktopControlService {
  const auditLog = { append: async () => undefined };
  const source = { kind: 'desktop' } as const;
  const classes = ['capture', 'input'] as const;
  const grant = new DesktopGrantService({
    backend,
    auditLog,
    approvalGuardProbe: { isReady: () => true },
  });
  const challenge = grant.requestChallenge(
    { session, sessionGeneration: 1, classes },
    source,
  );
  if (!challenge.ok) throw new Error(challenge.refusal.reason);
  const { challengeId, epoch } = challenge.value;
  const consent = grant.answerChallenge(
    { challengeId, epoch, session, sessionGeneration: 1, classes },
    source,
  );
  if (!consent.ok) throw new Error(consent.refusal.reason);
  return new DesktopControlService(backend, 'linux', grant.asGate(), {
    auditLog,
    getSessionGeneration: (handle) => grant.getSessionGeneration(handle),
    ...(onBackendFailure ? { onBackendFailure } : {}),
  });
}

describe('buildDesktopNamespace', () => {
  it('returns a plain object literal with NullDesktopBackend fallback when no capabilities are provided', async () => {
    const ns = buildDesktopNamespace();
    expect(Object.getPrototypeOf(ns)).toBe(Object.prototype);

    const caps = await ns.getCapabilities();
    expect(Object.keys(caps.operations).sort()).toEqual(
      [...DESKTOP_OPERATIONS].sort(),
    );
    for (const op of DESKTOP_OPERATIONS) {
      expect(caps.operations[op]).toEqual({
        supported: false,
        category: 'no-backend',
        reason: expect.any(String),
      });
    }

    const session = toSessionHandle('session-1');
    expect(await ns.listMonitors(session)).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'listMonitors',
        message: expect.any(String),
      },
    });
    expect(await ns.click(session, { button: 'left', clickCount: 1 })).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'click',
        message: expect.any(String),
      },
    });
  });

  it('delegates every DesktopControlPort method to the provided capabilities instance', async () => {
    const displayId = deriveMonitorId('display-1');
    const monitors: MonitorInfo[] = [
      {
        id: displayId,
        isPrimary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        physicalSize: { width: 1920, height: 1080 },
        scaleFactor: 1,
      },
    ];
    const backend: DesktopBackend = {
      getCapabilities: jest.fn(async () => ({
        listMonitors: true as const,
        captureScreen: true as const,
        captureRegion: true as const,
        movePointer: true as const,
        click: true as const,
        scroll: true as const,
        drag: true as const,
        pressKeys: true as const,
        typeText: true as const,
      })),
      listMonitors: jest.fn(async () => ({
        ok: true as const,
        value: [
          {
            nativeId: 'display-1',
            isPrimary: true,
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            physicalSize: { width: 1920, height: 1080 },
            scaleFactor: 1,
          },
        ],
      })),
      captureScreen: jest.fn(async () => ({
        ok: true as const,
        value: {
          raster: { x: 0, y: 0, width: 1920, height: 1080 },
          mimeType: 'image/png' as const,
          data: new Uint8Array([1, 2, 3]),
        },
      })),
      captureRegion: jest.fn(async () => ({
        ok: true as const,
        value: {
          raster: { x: 0, y: 0, width: 100, height: 100 },
          mimeType: 'image/png' as const,
          data: new Uint8Array([4, 5, 6]),
        },
      })),
      movePointer: jest.fn(async () => ({
        ok: true as const,
        value: undefined,
      })),
      click: jest.fn(async () => ({ ok: true as const, value: undefined })),
      scroll: jest.fn(async () => ({ ok: true as const, value: undefined })),
      drag: jest.fn(async () => ({ ok: true as const, value: undefined })),
      pressKeys: jest.fn(async () => ({ ok: true as const, value: undefined })),
      typeText: jest.fn(async () => ({ ok: true as const, value: undefined })),
      readActiveWindow: jest.fn(async () => ({
        ok: true as const,
        value: { title: 'Window', application: 'App' },
      })),
      closeSession: jest.fn(async () => ({
        ok: true as const,
        value: undefined,
      })),
      drainInput: jest.fn(async () => ({
        ok: true as const,
        value: undefined,
      })),
    };

    const session = toSessionHandle('session-2');
    const service: DesktopControlPort = createGrantedService(backend, session);
    const ns = buildDesktopNamespace({ capabilities: service });

    const caps: DesktopCapabilities = await ns.getCapabilities();
    expect(caps.platform).toBe('linux');
    expect(caps.operations.click).toEqual({ supported: true });

    const listed: Result<readonly MonitorInfo[]> =
      await ns.listMonitors(session);
    expect(listed).toEqual({ ok: true, value: monitors });

    expect(
      await ns.captureScreen(session, { monitorId: displayId }),
    ).toMatchObject({
      ok: true,
      value: { monitorId: displayId },
    });
    expect(
      await ns.captureRegion(session, {
        monitorId: displayId,
        region: { x: 0, y: 0, width: 100, height: 100 },
      }),
    ).toMatchObject({ ok: true, value: { monitorId: displayId } });
    expect(await ns.movePointer(session, { point: { x: 10, y: 20 } })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await ns.click(session, { button: 'right', clickCount: 2 })).toEqual(
      {
        ok: true,
        value: undefined,
      },
    );
    expect(await ns.scroll(session, { deltaX: 0, deltaY: 120 })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(
      await ns.drag(session, {
        button: 'left',
        path: [
          { x: 10, y: 10 },
          { x: 50, y: 50 },
        ],
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(await ns.pressKeys(session, { keys: ['Control', 'c'] })).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await ns.typeText(session, { text: 'hello' })).toEqual({
      ok: true,
      value: undefined,
    });

    // Ensure NullDesktopBackend type import stays used cleanly as runtime sanity check.
    expect(new NullDesktopBackend()).toBeInstanceOf(NullDesktopBackend);
  });
});
