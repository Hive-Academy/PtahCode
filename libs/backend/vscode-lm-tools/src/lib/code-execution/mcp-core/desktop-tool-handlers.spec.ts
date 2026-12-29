import type {
  BackendMonitor,
  DesktopBackend,
  DesktopControlPort,
  DesktopPlatform,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  DESKTOP_OPERATIONS,
  DesktopControlService,
  DesktopGrantService,
  NullDesktopBackend,
  deriveMonitorId,
  formatUnsupportedReason,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import { buildDesktopNamespace } from '../namespace-builders/desktop-namespace.builder';
import {
  DESKTOP_CAPTURE_DELIVERY_VERIFIED,
  handleDesktopToolCall,
} from './desktop-tool-handlers';
import {
  DESKTOP_CAPABILITIES_TOOL_NAME,
  DESKTOP_CAPTURE_REGION_TOOL_NAME,
  DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
  DESKTOP_CLICK_TOOL_NAME,
  DESKTOP_DRAG_TOOL_NAME,
  DESKTOP_LIST_MONITORS_TOOL_NAME,
  DESKTOP_MOVE_POINTER_TOOL_NAME,
  DESKTOP_PRESS_KEYS_TOOL_NAME,
  DESKTOP_SCROLL_TOOL_NAME,
  DESKTOP_TYPE_TEXT_TOOL_NAME,
} from './desktop-tools';
import {
  DEFAULT_TOOL_RESULT_BUDGET_CHARS,
  DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
} from './tool-result-budget';
import { countTokensPiecewise } from '@ptah-extension/tool-output-reducers';

const SENTINEL = 'SECRET42';
const SENTINEL_B64 = Buffer.from(SENTINEL).toString('base64');
const SENTINEL_MONITOR_ID = deriveMonitorId(SENTINEL);
const SENTINEL_B64_MONITOR_ID = deriveMonitorId(SENTINEL_B64);

function createHealthyBackend(
  overrides: Partial<DesktopBackend> = {},
): DesktopBackend {
  const monitors: BackendMonitor[] = [
    {
      nativeId: SENTINEL,
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      physicalSize: { width: 1920, height: 1080 },
      scaleFactor: 1,
    },
    {
      nativeId: SENTINEL_B64,
      isPrimary: false,
      bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
      physicalSize: { width: 3840, height: 2160 },
      scaleFactor: 1.5,
    },
  ];

  return {
    getCapabilities: async () => ({
      listMonitors: true,
      captureScreen: true,
      captureRegion: true,
      movePointer: true,
      click: true,
      scroll: true,
      drag: true,
      pressKeys: true,
      typeText: true,
    }),
    listMonitors: async () => ({ ok: true, value: monitors }),
    captureScreen: jest.fn(async () => ({
      ok: true as const,
      value: {
        raster: { x: 0, y: 0, width: 1920, height: 1080 },
        mimeType: 'image/png' as const,
        data: new Uint8Array([137, 80, 78, 71]),
      },
    })),
    captureRegion: jest.fn(async () => ({
      ok: true as const,
      value: {
        raster: { x: 0, y: 0, width: 100, height: 100 },
        mimeType: 'image/png' as const,
        data: new Uint8Array([137, 80, 78, 71]),
      },
    })),
    movePointer: async () => ({ ok: true, value: undefined }),
    click: async () => ({ ok: true, value: undefined }),
    scroll: async () => ({ ok: true, value: undefined }),
    drag: async () => ({ ok: true, value: undefined }),
    pressKeys: async () => ({ ok: true, value: undefined }),
    typeText: async () => ({ ok: true, value: undefined }),
    readActiveWindow: async () => ({
      ok: true,
      value: { title: 'Window', application: 'App' },
    }),
    closeSession: async () => ({ ok: true, value: undefined }),
    drainInput: async () => ({ ok: true, value: undefined }),
    ...overrides,
  };
}

/** The service with a grant of both classes for `session`, on fakes only. */
function createGrantedService(
  backend: DesktopBackend,
  platform: DesktopPlatform,
  session: SessionHandle,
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
  return new DesktopControlService(backend, platform, grant.asGate(), {
    auditLog,
    sessionGeneration: 1,
  });
}

describe('desktop-tool-handlers', () => {
  const session = toSessionHandle('tab-session-1');

  it('keeps DESKTOP_CAPTURE_DELIVERY_VERIFIED false in P1', () => {
    expect(DESKTOP_CAPTURE_DELIVERY_VERIFIED).toBe(false);
  });

  it('returns unsupported without calling the port for both capture tools', async () => {
    const backend = createHealthyBackend();
    const service = createGrantedService(backend, 'linux', session);
    const spyScreen = jest.spyOn(service, 'captureScreen');
    const spyRegion = jest.spyOn(service, 'captureRegion');

    const screenReply = await handleDesktopToolCall(
      DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
      { monitorId: SENTINEL_MONITOR_ID },
      session,
      service,
    );
    expect(screenReply.isError).toBe(true);
    expect(JSON.parse(screenReply.text)).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'captureScreen',
        message: 'Capture delivery is not verified.',
      },
    });

    const regionReply = await handleDesktopToolCall(
      DESKTOP_CAPTURE_REGION_TOOL_NAME,
      {
        monitorId: SENTINEL_MONITOR_ID,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      },
      session,
      service,
    );
    expect(regionReply.isError).toBe(true);
    expect(JSON.parse(regionReply.text)).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'captureRegion',
        message: 'Capture delivery is not verified.',
      },
    });

    expect(spyScreen).not.toHaveBeenCalled();
    expect(spyRegion).not.toHaveBeenCalled();
    expect(backend.captureScreen).not.toHaveBeenCalled();
    expect(backend.captureRegion).not.toHaveBeenCalled();

    const legacyIdReply = await handleDesktopToolCall(
      DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
      { monitorId: 'm0' },
      session,
      service,
    );
    expect(legacyIdReply.isError).toBe(true);
    expect(JSON.parse(legacyIdReply.text)).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-argument',
        operation: 'captureScreen',
      },
    });
  });

  it('reports captureScreen and captureRegion as delivery-not-verified in ptah_desktop_capabilities', async () => {
    const service = createGrantedService(
      createHealthyBackend(),
      'darwin',
      session,
    );
    const reply = await handleDesktopToolCall(
      DESKTOP_CAPABILITIES_TOOL_NAME,
      {},
      session,
      service,
    );
    expect(reply.isError).toBe(false);
    const parsed = JSON.parse(reply.text) as {
      ok: boolean;
      value: {
        platform: string;
        operations: Record<
          string,
          { supported: boolean; category?: string; reason?: string }
        >;
      };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.value.platform).toBe('darwin');
    expect(parsed.value.operations['captureScreen']).toEqual({
      supported: false,
      category: 'delivery-not-verified',
      reason: 'Capture delivery is not verified.',
    });
    expect(parsed.value.operations['captureRegion']).toEqual({
      supported: false,
      category: 'delivery-not-verified',
      reason: 'Capture delivery is not verified.',
    });
    expect(parsed.value.operations['click']).toEqual({ supported: true });
  });

  it('returns nine backend-unavailable entries when port.getCapabilities throws', async () => {
    const throwingNameError = new Error(SENTINEL);
    Object.defineProperty(throwingNameError, 'name', {
      get: () => {
        throw new Error(SENTINEL_B64);
      },
    });
    const throwingPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      getCapabilities: async () => {
        throw throwingNameError;
      },
    };
    const reply = await handleDesktopToolCall(
      DESKTOP_CAPABILITIES_TOOL_NAME,
      {},
      session,
      throwingPort,
    );
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain(SENTINEL);
    expect(reply.text).not.toContain(SENTINEL_B64);
    const parsed = JSON.parse(reply.text) as {
      ok: boolean;
      value: {
        operations: Record<string, { supported: boolean; category?: string }>;
      };
    };
    expect(parsed.ok).toBe(true);
    for (const op of DESKTOP_OPERATIONS) {
      expect(parsed.value.operations[op]?.supported).toBe(false);
      expect(parsed.value.operations[op]?.category).toBe('backend-unavailable');
    }
  });

  it('strips nativeId sentinels from listMonitors and obeys text/token budgets for 17 monitors', async () => {
    const twoMonitorService = createGrantedService(
      createHealthyBackend(),
      'linux',
      session,
    );
    const twoReply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      twoMonitorService,
    );
    expect(twoReply.isError).toBe(false);
    expect(twoReply.text).not.toContain(SENTINEL);
    expect(twoReply.text).not.toContain(SENTINEL_B64);
    const twoParsed = JSON.parse(twoReply.text) as {
      ok: boolean;
      value: Array<{ id: string }>;
    };
    expect(twoParsed.value.map((m) => m.id)).toEqual([
      SENTINEL_MONITOR_ID,
      SENTINEL_B64_MONITOR_ID,
    ]);

    const seventeenMonitors: BackendMonitor[] = Array.from(
      { length: 17 },
      (_, idx) => ({
        nativeId: `native-id-${idx}-${SENTINEL}`,
        isPrimary: idx === 0,
        bounds: {
          x: idx * 1920.123456789,
          y: -100.987654321,
          width: 1920.555555,
          height: 1080.444444,
        },
        physicalSize: { width: 3840, height: 2160 },
        scaleFactor: 1.333333333,
      }),
    );
    const seventeenService = createGrantedService(
      createHealthyBackend({
        listMonitors: async () => ({ ok: true, value: seventeenMonitors }),
      }),
      'linux',
      session,
    );
    const budgetReply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      seventeenService,
    );
    expect(budgetReply.isError).toBe(false);
    expect(budgetReply.text).not.toContain(SENTINEL);
    const budgetParsed = JSON.parse(budgetReply.text) as {
      ok: boolean;
      value: Array<{
        id: string;
        bounds: { x: number; y: number; width: number; height: number };
        scaleFactor: number;
      }>;
    };
    expect(budgetParsed.value).toHaveLength(16);
    expect(budgetParsed.value[1].bounds.x).toBe(1920.123);
    expect(budgetParsed.value[1].scaleFactor).toBe(1.333);
    expect(budgetReply.text.length).toBeLessThan(
      DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    );
    expect(countTokensPiecewise(budgetReply.text)).toBeLessThan(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
  });

  it('omits value on void tool success and never leaks typed text or unknown keys', async () => {
    const service = createGrantedService(
      createHealthyBackend(),
      'linux',
      session,
    );

    for (const [toolName, args] of [
      [DESKTOP_MOVE_POINTER_TOOL_NAME, { x: 10, y: 20 }],
      [DESKTOP_CLICK_TOOL_NAME, {}],
      [DESKTOP_SCROLL_TOOL_NAME, { deltaY: -100 }],
      [
        DESKTOP_DRAG_TOOL_NAME,
        {
          path: [
            { x: 0, y: 0 },
            { x: 100, y: 100 },
          ],
        },
      ],
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: ['Control', 'c'] }],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: `${SENTINEL}:${SENTINEL_B64}` }],
    ] as const) {
      const reply = await handleDesktopToolCall(
        toolName,
        args,
        session,
        service,
      );
      expect(reply.isError).toBe(false);
      expect(reply.text).toBe('{"ok":true}');
      expect(reply.text).not.toContain(SENTINEL);
      expect(reply.text).not.toContain(SENTINEL_B64);
    }

    const unknownKeyReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      { [SENTINEL]: 1, [SENTINEL_B64]: 2 },
      session,
      service,
    );
    expect(unknownKeyReply.isError).toBe(true);
    expect(unknownKeyReply.text).not.toContain(SENTINEL);
    expect(unknownKeyReply.text).not.toContain(SENTINEL_B64);
    const parsedErr = JSON.parse(unknownKeyReply.text) as {
      ok: boolean;
      error: { code: string; operation: string; message: string };
    };
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.error.code).toBe('invalid-argument');
    expect(parsedErr.error.message).toContain('(root)');
  });

  it('never leaks thrown sentinels or non-errors and handles NullDesktopBackend cleanly', async () => {
    const nullService = createGrantedService(
      new NullDesktopBackend(),
      'linux',
      session,
    );
    expect(
      JSON.parse(
        (
          await handleDesktopToolCall(
            DESKTOP_CLICK_TOOL_NAME,
            {},
            session,
            nullService,
          )
        ).text,
      ),
    ).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'click',
        message: formatUnsupportedReason('no-backend', 'linux'),
      },
    });

    const rogueUnsupportedPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      click: async () => ({
        ok: false,
        error: {
          code: 'unsupported',
          operation: 'click',
          message: `backend-${SENTINEL}`,
        },
      }),
    };
    const rogueUnsupportedReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      {},
      session,
      rogueUnsupportedPort,
    );
    expect(rogueUnsupportedReply.isError).toBe(true);
    expect(rogueUnsupportedReply.text).not.toContain(SENTINEL);
    expect(JSON.parse(rogueUnsupportedReply.text)).toEqual({
      ok: false,
      error: {
        code: 'unsupported',
        operation: 'click',
        message: 'Desktop control operation is not supported.',
      },
    });

    const throwingBackend = createHealthyBackend({
      click: async () => {
        throw `${SENTINEL}:${SENTINEL_B64}`;
      },
    });
    const service = createGrantedService(throwingBackend, 'linux', session);
    const failReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      {},
      session,
      service,
    );
    expect(failReply.isError).toBe(true);
    expect(failReply.text).not.toContain(SENTINEL);
    expect(failReply.text).not.toContain(SENTINEL_B64);

    // Outer catch boundary: even if port itself rejects with a throwing getter, never rejects or reads it.
    const hostileError = {};
    Object.defineProperty(hostileError, 'name', {
      get: () => {
        throw new Error(SENTINEL);
      },
    });
    const brokenPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      click: async () => {
        throw hostileError;
      },
    };
    const caughtReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      {},
      session,
      brokenPort,
    );
    expect(caughtReply.isError).toBe(true);
    expect(caughtReply.text).not.toContain(SENTINEL);
    expect(JSON.parse(caughtReply.text)).toEqual({
      ok: false,
      error: {
        code: 'backend-failure',
        operation: 'click',
        message: 'Desktop control backend operation failed.',
      },
    });

    const invalidCapsReply = await handleDesktopToolCall(
      DESKTOP_CAPABILITIES_TOOL_NAME,
      { unexpected: true },
      session,
      brokenPort,
    );
    expect(invalidCapsReply.isError).toBe(true);
    const parsedCapsErr = JSON.parse(invalidCapsReply.text) as {
      ok: boolean;
      error: { code: string; operation: string; message: string };
    };
    expect(parsedCapsErr.ok).toBe(false);
    expect(parsedCapsErr.error.code).toBe('invalid-argument');
    expect(parsedCapsErr.error.operation).toBe('getCapabilities');
    expect(parsedCapsErr.error.operation).not.toBe('listMonitors');
  });

  it('rejects null args as invalid-argument with zero port calls while defaulting undefined and {}', async () => {
    const backend = createHealthyBackend();
    const service = createGrantedService(backend, 'linux', session);
    const clickSpy = jest.spyOn(service, 'click');

    const nullReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      null,
      session,
      service,
    );
    expect(nullReply.isError).toBe(true);
    expect(JSON.parse(nullReply.text)).toMatchObject({
      ok: false,
      error: { code: 'invalid-argument', operation: 'click' },
    });
    expect(clickSpy).not.toHaveBeenCalled();

    const emptyReply = await handleDesktopToolCall(
      DESKTOP_CLICK_TOOL_NAME,
      {},
      session,
      service,
    );
    expect(emptyReply.isError).toBe(false);
    expect(clickSpy).toHaveBeenCalledWith(session, {
      button: 'left',
      clickCount: 1,
    });
  });

  it('rejects monitors whose rounded dimensions, scale factor, or coordinates become non-positive or non-finite', async () => {
    const baseMonitor: BackendMonitor = {
      nativeId: 'm-bad',
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      physicalSize: { width: 1920, height: 1080 },
      scaleFactor: 1,
    };

    const badServiceMonitors: BackendMonitor[] = [
      { ...baseMonitor, bounds: { x: 0, y: 0, width: 0.0001, height: 1080 } },
      { ...baseMonitor, bounds: { x: 0, y: 0, width: 1920, height: 0.0001 } },
      { ...baseMonitor, scaleFactor: 0.0001 },
      { ...baseMonitor, bounds: { x: 1e308, y: 0, width: 1920, height: 1080 } },
      {
        ...baseMonitor,
        bounds: { x: 0, y: -1e308, width: 1920, height: 1080 },
      },
      { ...baseMonitor, scaleFactor: 1e308 },
    ];

    for (const monitor of badServiceMonitors) {
      const service = createGrantedService(
        createHealthyBackend({
          listMonitors: async () => ({ ok: true, value: [monitor] }),
        }),
        'linux',
        session,
      );
      const reply = await handleDesktopToolCall(
        DESKTOP_LIST_MONITORS_TOOL_NAME,
        {},
        session,
        service,
      );
      expect(reply.isError).toBe(true);
      expect(JSON.parse(reply.text)).toEqual({
        ok: false,
        error: {
          code: 'backend-failure',
          operation: 'listMonitors',
          message: 'Desktop control backend operation failed.',
        },
      });
    }

    const tinyPhysicalPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      listMonitors: async () => ({
        ok: true,
        value: [
          {
            id: 'm00000000',
            isPrimary: true,
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            physicalSize: { width: 0.1, height: 1080 },
            scaleFactor: 1,
          },
        ],
      }),
    };
    const tinyPhysicalReply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      tinyPhysicalPort,
    );
    expect(tinyPhysicalReply.isError).toBe(true);
    expect(JSON.parse(tinyPhysicalReply.text)).toEqual({
      ok: false,
      error: {
        code: 'backend-failure',
        operation: 'listMonitors',
        message: 'Desktop control backend operation failed.',
      },
    });
  });
});
