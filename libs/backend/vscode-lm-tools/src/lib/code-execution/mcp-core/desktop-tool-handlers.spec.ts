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
  getErrorMessage,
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
    getSessionGeneration: (handle) => grant.getSessionGeneration(handle),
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

    // Invalid payloads on typeText / pressKeys never echo input text or arbitrary keys.
    const invalidType = await handleDesktopToolCall(
      DESKTOP_TYPE_TEXT_TOOL_NAME,
      { text: 123, [SENTINEL]: SENTINEL },
      session,
      service,
    );
    expect(invalidType.isError).toBe(true);
    expect(invalidType.text).not.toContain(SENTINEL);

    const invalidKeys = await handleDesktopToolCall(
      DESKTOP_PRESS_KEYS_TOOL_NAME,
      { keys: SENTINEL, [SENTINEL_B64]: SENTINEL },
      session,
      service,
    );
    expect(invalidKeys.isError).toBe(true);
    expect(invalidKeys.text).not.toContain(SENTINEL);
    expect(invalidKeys.text).not.toContain(SENTINEL_B64);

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

  it('rejects duplicate monitor ids past index 15 (e.g. index 17) and preserves primary past cap', async () => {
    const monitorsWithDupAt17 = Array.from({ length: 18 }, (_, idx) => ({
      id: deriveMonitorId(idx === 17 ? 'dup-0' : `dup-${idx}`),
      isPrimary: idx === 0,
      bounds: { x: idx * 1920, y: 0, width: 1920, height: 1080 },
      physicalSize: { width: 1920, height: 1080 },
      scaleFactor: 1,
    }));
    const dupPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      listMonitors: async () => ({
        ok: true,
        value: monitorsWithDupAt17,
      }),
    };
    const dupReply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      dupPort,
    );
    expect(dupReply.isError).toBe(true);
    expect(JSON.parse(dupReply.text)).toEqual({
      ok: false,
      error: {
        code: 'backend-failure',
        operation: 'listMonitors',
        message: 'Desktop control backend operation failed.',
      },
    });

    const monitorsWithDupAt16 = Array.from({ length: 17 }, (_, idx) => ({
      id: deriveMonitorId(idx === 16 ? 'dup16-0' : `dup16-${idx}`),
      isPrimary: idx === 0,
      bounds: { x: idx * 1920, y: 0, width: 1920, height: 1080 },
      physicalSize: { width: 1920, height: 1080 },
      scaleFactor: 1,
    }));
    const dup16Reply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      {
        ...buildDesktopNamespace(),
        listMonitors: async () => ({
          ok: true,
          value: monitorsWithDupAt16,
        }),
      },
    );
    expect(dup16Reply.isError).toBe(true);

    const primaryAt17Monitors = Array.from({ length: 18 }, (_, idx) => ({
      id: deriveMonitorId(`unique-${idx}`),
      isPrimary: idx === 17,
      bounds: { x: idx * 1920, y: 0, width: 1920, height: 1080 },
      physicalSize: { width: 1920, height: 1080 },
      scaleFactor: 1,
    }));
    const primaryAt17Port: DesktopControlPort = {
      ...buildDesktopNamespace(),
      listMonitors: async () => ({
        ok: true,
        value: primaryAt17Monitors,
      }),
    };
    const cappedReply = await handleDesktopToolCall(
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      {},
      session,
      primaryAt17Port,
    );
    expect(cappedReply.isError).toBe(false);
    const parsed = JSON.parse(cappedReply.text) as {
      ok: boolean;
      value: Array<{ id: string; isPrimary: boolean }>;
    };
    expect(parsed.value).toHaveLength(16);
    expect(parsed.value.some((m) => m.isPrimary)).toBe(true);
    expect(parsed.value[15]?.id).toBe(deriveMonitorId('unique-17'));
  });

  it('never echoes input sentinels across typeText, pressKeys, or drag error paths', async () => {
    const secret = 'SENTINEL-hunter2-xyz';
    const throwingBackend = createHealthyBackend({
      typeText: async () => {
        throw new Error(`threw ${secret}`);
      },
      pressKeys: async () => {
        throw new Error(`threw ${secret}`);
      },
    });
    const service = createGrantedService(throwingBackend, 'linux', session);
    const echoingPort: DesktopControlPort = {
      ...buildDesktopNamespace(),
      typeText: async () => ({
        ok: false,
        error: {
          code: 'backend-failure',
          operation: 'typeText',
          message: `backend echoed ${secret}`,
        },
      }),
    };

    const badPayloads: Array<[string, unknown]> = [
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: `${secret}\0` }],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: 123, [secret]: secret }],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: { [secret]: 1 } }],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: secret, extra: secret }],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, secret],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, null],
      [DESKTOP_TYPE_TEXT_TOOL_NAME, { text: secret }], // backend throw echo
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: [secret, secret] }],
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: { [secret]: 1 } }],
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: 'x'.repeat(100) + secret }],
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: ['Enter'], [secret]: 1 }],
      [DESKTOP_PRESS_KEYS_TOOL_NAME, { keys: ['Control', 'a'] }], // backend throw echo
      [
        DESKTOP_DRAG_TOOL_NAME,
        {
          path: [
            { x: 0, y: 0, [secret]: 1 },
            { x: 1, y: 1 },
          ],
        },
      ],
    ];

    for (const [toolName, args] of badPayloads) {
      const reply = await handleDesktopToolCall(
        toolName,
        args,
        session,
        service,
      );
      expect(reply.isError).toBe(true);
      expect(reply.text).not.toContain(secret);
    }

    const echoPortReply = await handleDesktopToolCall(
      DESKTOP_TYPE_TEXT_TOOL_NAME,
      { text: secret },
      session,
      echoingPort,
    );
    expect(echoPortReply.isError).toBe(true);
    expect(echoPortReply.text).not.toContain(secret);
  });

  it.each([
    'lease-held',
    'revoked',
    'expired',
    'paused-for-user',
    'input-not-consented',
    'stale-capture',
    'guard-missing',
  ] as const)(
    'keeps the grant error code %s with its fixed host message',
    async (code) => {
      const port: DesktopControlPort = {
        ...buildDesktopNamespace(),
        click: async () => ({
          ok: false,
          error: { code, operation: 'click', message: SENTINEL },
        }),
      };
      const reply = await handleDesktopToolCall(
        DESKTOP_CLICK_TOOL_NAME,
        {},
        session,
        port,
      );
      expect(reply.isError).toBe(true);
      expect(reply.text).not.toContain(SENTINEL);
      expect(JSON.parse(reply.text)).toEqual({
        ok: false,
        error: { code, operation: 'click', message: getErrorMessage(code) },
      });
    },
  );
});
