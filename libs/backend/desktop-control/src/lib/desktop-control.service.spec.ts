import type {
  BackendCapability,
  BackendCapture,
  BackendMonitor,
  BackendResult,
  ClickParams,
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
import { capturePixelToLogical } from './coordinates';
import { DesktopControlService } from './desktop-control.service';
import { formatUnsupportedReason } from './messages';
import { deriveMonitorId } from './monitor-id';
import { DESKTOP_OPERATIONS } from './operations';
import { toSessionHandle } from './session-handle';

const SENTINEL = 'SECRET42';
const SENTINEL_B64 = Buffer.from(SENTINEL).toString('base64');
const SENTINEL_MONITOR_ID = deriveMonitorId(SENTINEL);
const SENTINEL_B64_MONITOR_ID = deriveMonitorId(SENTINEL_B64);

function allSupportedCapabilities(): Readonly<
  Record<DesktopOperation, BackendCapability>
> {
  return {
    listMonitors: true,
    captureScreen: true,
    captureRegion: true,
    movePointer: true,
    click: true,
    scroll: true,
    drag: true,
    pressKeys: true,
    typeText: true,
  };
}

function makeBackendMonitor(
  nativeId: string,
  isPrimary: boolean,
  x: number,
  y = 0,
): BackendMonitor {
  return {
    nativeId,
    isPrimary,
    bounds: { x, y, width: 1000, height: 800 },
    physicalSize: { width: 1500, height: 1200 },
    scaleFactor: 1.5,
  };
}

type RecordedInputCall =
  | {
      readonly method: 'movePointer';
      readonly session: SessionHandle;
      readonly params: MovePointerParams;
      readonly monitors: readonly BackendMonitor[];
    }
  | {
      readonly method: 'click';
      readonly session: SessionHandle;
      readonly params: ClickParams;
    }
  | {
      readonly method: 'scroll';
      readonly session: SessionHandle;
      readonly params: ScrollParams;
    }
  | {
      readonly method: 'drag';
      readonly session: SessionHandle;
      readonly params: DragParams;
      readonly monitors: readonly BackendMonitor[];
    }
  | {
      readonly method: 'pressKeys';
      readonly session: SessionHandle;
      readonly params: PressKeysParams;
    }
  | {
      readonly method: 'typeText';
      readonly session: SessionHandle;
      readonly params: TypeTextParams;
    };

function createFakeBackend(
  overrides: Partial<DesktopBackend> = {},
): DesktopBackend & {
  calls: Record<DesktopOperation, number>;
  inputCalls: RecordedInputCall[];
  monitors: readonly BackendMonitor[];
  lastCapturedNativeId?: string;
} {
  const calls: Record<DesktopOperation, number> = {
    listMonitors: 0,
    captureScreen: 0,
    captureRegion: 0,
    movePointer: 0,
    click: 0,
    scroll: 0,
    drag: 0,
    pressKeys: 0,
    typeText: 0,
  };
  const inputCalls: RecordedInputCall[] = [];
  const monitors: readonly BackendMonitor[] = [
    makeBackendMonitor(SENTINEL, true, 0),
    makeBackendMonitor(SENTINEL_B64, false, 1000),
  ];

  const backend: DesktopBackend & {
    calls: Record<DesktopOperation, number>;
    inputCalls: RecordedInputCall[];
    monitors: readonly BackendMonitor[];
    lastCapturedNativeId?: string;
  } = {
    calls,
    inputCalls,
    monitors,
    async getCapabilities() {
      return allSupportedCapabilities();
    },
    async listMonitors(_session: SessionHandle) {
      calls.listMonitors += 1;
      return { ok: true, value: monitors };
    },
    async captureScreen(
      _session: SessionHandle,
      monitor: BackendMonitor,
    ): Promise<BackendResult<BackendCapture>> {
      calls.captureScreen += 1;
      backend.lastCapturedNativeId = monitor.nativeId;
      return {
        ok: true,
        value: {
          raster: { x: 0, y: 0, width: 1500, height: 1200 },
          mimeType: 'image/png',
          data: new Uint8Array([1, 2, 3]),
        },
      };
    },
    async captureRegion(
      _session: SessionHandle,
      monitor: BackendMonitor,
      _region: LogicalRect,
    ): Promise<BackendResult<BackendCapture>> {
      calls.captureRegion += 1;
      backend.lastCapturedNativeId = monitor.nativeId;
      return {
        ok: true,
        value: {
          raster: { x: 1, y: 0, width: 4, height: 3 },
          mimeType: 'image/jpeg',
          data: new Uint8Array([4, 5]),
        },
      };
    },
    async movePointer(
      callSession: SessionHandle,
      params: MovePointerParams,
      callMonitors: readonly BackendMonitor[],
    ) {
      calls.movePointer += 1;
      inputCalls.push({
        method: 'movePointer',
        session: callSession,
        params,
        monitors: callMonitors,
      });
      return { ok: true, value: undefined };
    },
    async click(callSession: SessionHandle, params: ClickParams) {
      calls.click += 1;
      inputCalls.push({
        method: 'click',
        session: callSession,
        params,
      });
      return { ok: true, value: undefined };
    },
    async scroll(callSession: SessionHandle, params: ScrollParams) {
      calls.scroll += 1;
      inputCalls.push({
        method: 'scroll',
        session: callSession,
        params,
      });
      return { ok: true, value: undefined };
    },
    async drag(
      callSession: SessionHandle,
      params: DragParams,
      callMonitors: readonly BackendMonitor[],
    ) {
      calls.drag += 1;
      inputCalls.push({
        method: 'drag',
        session: callSession,
        params,
        monitors: callMonitors,
      });
      return { ok: true, value: undefined };
    },
    async pressKeys(callSession: SessionHandle, params: PressKeysParams) {
      calls.pressKeys += 1;
      inputCalls.push({
        method: 'pressKeys',
        session: callSession,
        params,
      });
      return { ok: true, value: undefined };
    },
    async typeText(callSession: SessionHandle, params: TypeTextParams) {
      calls.typeText += 1;
      inputCalls.push({
        method: 'typeText',
        session: callSession,
        params,
      });
      return { ok: true, value: undefined };
    },
    ...overrides,
  };

  return backend;
}

describe('DesktopControlService', () => {
  const session = toSessionHandle('sess-123');

  describe('happy path for every operation', () => {
    it('executes all 9 operations successfully and returns copied results', async () => {
      const backend = createFakeBackend();
      const service = new DesktopControlService(backend, 'linux');

      const caps = await service.getCapabilities();
      for (const op of DESKTOP_OPERATIONS) {
        expect(caps.operations[op]).toEqual({ supported: true });
      }

      const listRes = await service.listMonitors(session);
      expect(listRes.ok).toBe(true);
      if (listRes.ok) {
        expect(listRes.value.map((m) => m.id)).toEqual([
          SENTINEL_MONITOR_ID,
          SENTINEL_B64_MONITOR_ID,
        ]);
      }

      const screenRes = await service.captureScreen(session, {
        monitorId: SENTINEL_B64_MONITOR_ID,
      });
      expect(screenRes.ok).toBe(true);
      if (screenRes.ok) {
        expect(screenRes.value.monitorId).toBe(SENTINEL_B64_MONITOR_ID);
        expect(screenRes.value.monitorOrigin).toEqual({ x: 1000, y: 0 });
        expect(screenRes.value.scaleFactor).toBe(1.5);
        expect(screenRes.value.raster).toEqual({
          x: 0,
          y: 0,
          width: 1500,
          height: 1200,
        });
        expect(Array.from(screenRes.value.data)).toEqual([1, 2, 3]);
      }

      const regionRes = await service.captureRegion(session, {
        monitorId: SENTINEL_MONITOR_ID,
        region: { x: 1, y: 0, width: 2, height: 2 },
      });
      expect(regionRes.ok).toBe(true);
      if (regionRes.ok) {
        expect(regionRes.value.monitorId).toBe(SENTINEL_MONITOR_ID);
        expect(regionRes.value.monitorOrigin).toEqual({ x: 0, y: 0 });
        expect(regionRes.value.mimeType).toBe('image/jpeg');
      }

      backend.inputCalls.length = 0;
      expect(
        await service.movePointer(session, { point: { x: 1500, y: 100 } }),
      ).toEqual({ ok: true, value: undefined });
      expect(backend.inputCalls).toEqual([
        {
          method: 'movePointer',
          session,
          params: { point: { x: 1500, y: 100 } },
          monitors: backend.monitors,
        },
      ]);

      backend.inputCalls.length = 0;
      expect(
        await service.click(session, { button: 'left', clickCount: 2 }),
      ).toEqual({ ok: true, value: undefined });
      expect(backend.inputCalls).toEqual([
        {
          method: 'click',
          session,
          params: { button: 'left', clickCount: 2 },
        },
      ]);

      backend.inputCalls.length = 0;
      expect(
        await service.scroll(session, { deltaX: -120, deltaY: 240 }),
      ).toEqual({ ok: true, value: undefined });
      expect(backend.inputCalls).toEqual([
        {
          method: 'scroll',
          session,
          params: { deltaX: -120, deltaY: 240 },
        },
      ]);

      backend.inputCalls.length = 0;
      expect(
        await service.drag(session, {
          button: 'right',
          path: [
            { x: 10, y: 10 },
            { x: 1200, y: 200 },
          ],
        }),
      ).toEqual({ ok: true, value: undefined });
      expect(backend.inputCalls).toEqual([
        {
          method: 'drag',
          session,
          params: {
            button: 'right',
            path: [
              { x: 10, y: 10 },
              { x: 1200, y: 200 },
            ],
          },
          monitors: backend.monitors,
        },
      ]);

      backend.inputCalls.length = 0;
      expect(
        await service.pressKeys(session, { keys: ['Control', 'c'] }),
      ).toEqual({ ok: true, value: undefined });
      expect(backend.inputCalls).toEqual([
        {
          method: 'pressKeys',
          session,
          params: { keys: ['Control', 'c'] },
        },
      ]);

      backend.inputCalls.length = 0;
      expect(await service.typeText(session, { text: 'hello' })).toEqual({
        ok: true,
        value: undefined,
      });
      expect(backend.inputCalls).toEqual([
        {
          method: 'typeText',
          session,
          params: { text: 'hello' },
        },
      ]);

      expect(backend.calls.movePointer).toBe(1);
      expect(backend.calls.click).toBe(1);
      expect(backend.calls.scroll).toBe(1);
      expect(backend.calls.drag).toBe(1);
      expect(backend.calls.pressKeys).toBe(1);
      expect(backend.calls.typeText).toBe(1);
    });

    it('isolates returned CaptureResult data buffer from backend mutations', async () => {
      const sharedBytes = new Uint8Array([9, 8, 7]);
      const backend = createFakeBackend({
        async captureScreen() {
          return {
            ok: true,
            value: {
              raster: { x: 0, y: 0, width: 10, height: 10 },
              mimeType: 'image/png',
              data: sharedBytes,
            },
          };
        },
      });
      const service = new DesktopControlService(backend, 'win32');
      const res = await service.captureScreen(session, {
        monitorId: SENTINEL_MONITOR_ID,
      });
      sharedBytes[0] = 99;
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.data[0]).toBe(9);
      }
    });
  });

  describe('effective capabilities and prerequisites', () => {
    it('marks captureScreen, captureRegion, movePointer, and drag as prerequisite-missing when listMonitors is unsupported', async () => {
      const backend = createFakeBackend({
        async getCapabilities() {
          return {
            ...allSupportedCapabilities(),
            listMonitors: 'not-implemented',
          };
        },
      });
      const service = new DesktopControlService(backend, 'darwin');
      const caps = await service.getCapabilities();

      expect(caps.operations.listMonitors).toEqual({
        supported: false,
        category: 'not-implemented',
        reason: expect.stringContaining('darwin'),
      });

      for (const op of [
        'captureScreen',
        'captureRegion',
        'movePointer',
        'drag',
      ] as const) {
        const cap = caps.operations[op];
        expect(cap.supported).toBe(false);
        if (!cap.supported) {
          expect(cap.category).toBe('prerequisite-missing');
          expect(cap.reason.trim().length).toBeGreaterThan(0);
        }
      }

      for (const op of ['click', 'scroll', 'pressKeys', 'typeText'] as const) {
        expect(caps.operations[op]).toEqual({ supported: true });
      }

      const captureRes = await service.captureScreen(session, {
        monitorId: SENTINEL_MONITOR_ID,
      });
      expect(captureRes.ok).toBe(false);
      if (!captureRes.ok) {
        expect(captureRes.error.code).toBe('unsupported');
        expect(captureRes.error.message).toBe(
          formatUnsupportedReason('prerequisite-missing', 'darwin'),
        );
      }
      expect(backend.calls.listMonitors).toBe(0);
      expect(backend.calls.captureScreen).toBe(0);
    });

    it('turns all nine capabilities into backend-unavailable when getCapabilities throws or returns malformed data', async () => {
      let shouldThrow = true;
      const backend = createFakeBackend({
        async getCapabilities() {
          if (shouldThrow) {
            throw new Error(SENTINEL);
          }
          return allSupportedCapabilities();
        },
      });
      const service = new DesktopControlService(backend, 'linux');
      const badCaps = await service.getCapabilities();

      for (const op of DESKTOP_OPERATIONS) {
        const cap = badCaps.operations[op];
        expect(cap.supported).toBe(false);
        if (!cap.supported) {
          expect(cap.category).toBe('backend-unavailable');
          expect(cap.reason).not.toContain(SENTINEL);
        }
      }

      const failedClick = await service.click(session, {
        button: 'left',
        clickCount: 1,
      });
      expect(failedClick.ok).toBe(false);
      expect(backend.calls.click).toBe(0);

      // Next healthy call succeeds.
      shouldThrow = false;
      const healthyClick = await service.click(session, {
        button: 'left',
        clickCount: 1,
      });
      expect(healthyClick).toEqual({ ok: true, value: undefined });
    });

    it('rejects malformed capability values such as prerequisite-missing from backend', async () => {
      const backend = createFakeBackend({
        async getCapabilities() {
          return {
            ...allSupportedCapabilities(),
            click: 'prerequisite-missing' as unknown as BackendCapability,
          };
        },
      });
      const service = new DesktopControlService(backend, 'other');
      const caps = await service.getCapabilities();
      for (const op of DESKTOP_OPERATIONS) {
        const cap = caps.operations[op];
        expect(cap.supported).toBe(false);
        if (!cap.supported) {
          expect(cap.category).toBe('backend-unavailable');
        }
      }
    });
  });

  describe('check ordering and argument validation', () => {
    it('checks effective capability before session handle and arguments', async () => {
      const backend = createFakeBackend({
        async getCapabilities() {
          return {
            ...allSupportedCapabilities(),
            click: 'not-implemented',
          };
        },
      });
      const service = new DesktopControlService(backend, 'linux');
      const res = await service.click(toSessionHandle(''), {
        button: 'left',
        clickCount: 99,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('unsupported');
      }
      expect(backend.calls.click).toBe(0);
    });

    it('rejects blank session handles with session-invalid before checking arguments', async () => {
      const backend = createFakeBackend();
      const service = new DesktopControlService(backend, 'linux');
      const res = await service.click(toSessionHandle('   '), {
        button: 'left',
        clickCount: 99,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('session-invalid');
      }
      expect(backend.calls.click).toBe(0);
    });

    it('validates argument bounds without calling backend', async () => {
      const backend = createFakeBackend();
      const service = new DesktopControlService(backend, 'linux');

      const invalidCases = await Promise.all([
        service.captureScreen(session, { monitorId: SENTINEL }),
        service.captureScreen(session, { monitorId: 'm0' }),
        service.captureScreen(session, { monitorId: 'm100' }),
        service.captureScreen(session, { monitorId: 'm1234567' }),
        service.captureScreen(session, { monitorId: 'm1234567g' }),
        service.captureScreen(session, { monitorId: 'M12345678' }),
        service.captureRegion(session, {
          monitorId: SENTINEL_MONITOR_ID,
          region: { x: 0, y: 0, width: 0, height: 10 },
        }),
        service.movePointer(session, { point: { x: Number.NaN, y: 0 } }),
        service.click(session, { button: 'left', clickCount: 4 }),
        service.click(session, { button: 'left', clickCount: 1.5 }),
        service.scroll(session, { deltaX: 0, deltaY: 0 }),
        service.scroll(session, { deltaX: 10_001, deltaY: 0 }),
        service.drag(session, { button: 'left', path: [{ x: 0, y: 0 }] }),
        service.pressKeys(session, { keys: [] }),
        service.pressKeys(session, { keys: ['a', 'a'] }),
        service.pressKeys(session, { keys: ['x'.repeat(33)] }),
        service.typeText(session, { text: '' }),
        service.typeText(session, { text: 'a\0b' }),
        service.typeText(session, { text: 'a'.repeat(10_001) }),
      ]);

      for (const res of invalidCases) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('invalid-argument');
        }
      }
      expect(backend.calls.listMonitors).toBe(0);
      expect(backend.calls.click).toBe(0);
    });

    it('returns out-of-bounds for coordinates outside monitors without calling operation', async () => {
      const backend = createFakeBackend();
      const service = new DesktopControlService(backend, 'linux');

      const regionOut = await service.captureRegion(session, {
        monitorId: SENTINEL_MONITOR_ID,
        region: { x: 900, y: 0, width: 200, height: 100 },
      });
      const moveOut = await service.movePointer(session, {
        point: { x: 5000, y: 0 },
      });
      const dragOut = await service.drag(session, {
        button: 'left',
        path: [
          { x: 10, y: 10 },
          { x: -1, y: 10 },
        ],
      });

      for (const res of [regionOut, moveOut, dragOut]) {
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('out-of-bounds');
        }
      }
      expect(backend.calls.captureRegion).toBe(0);
      expect(backend.calls.movePointer).toBe(0);
      expect(backend.calls.drag).toBe(0);
    });

    it('accepts captureRegion for inverse-mapped final pixel on right and bottom edges at scale 1.25 and rejects one pixel further', async () => {
      const scaledMonitor: BackendMonitor = {
        nativeId: 'scaled-neg',
        isPrimary: true,
        bounds: { x: -1536, y: -864, width: 1536, height: 864 },
        physicalSize: { width: 1920, height: 1080 },
        scaleFactor: 1.25,
      };
      const capturedRegions: LogicalRect[] = [];
      const backend = createFakeBackend({
        async listMonitors() {
          return { ok: true, value: [scaledMonitor] };
        },
        async captureRegion(_session, _monitor, region) {
          capturedRegions.push(region);
          return {
            ok: true,
            value: {
              raster: { x: 1919, y: 1079, width: 1, height: 1 },
              mimeType: 'image/png',
              data: new Uint8Array([1]),
            },
          };
        },
      });
      const service = new DesktopControlService(backend, 'linux');
      const onePx = 1 / scaledMonitor.scaleFactor;
      const fullCapture = {
        monitorOrigin: {
          x: scaledMonitor.bounds.x,
          y: scaledMonitor.bounds.y,
        },
        raster: { x: 0, y: 0, width: 1920, height: 1080 },
        scaleFactor: scaledMonitor.scaleFactor,
      };

      const scaledMonitorId = deriveMonitorId(scaledMonitor.nativeId);
      // Right edge final pixel (1919, 0)
      const rightEdgeStart = capturePixelToLogical(fullCapture, {
        x: 1919,
        y: 0,
      });
      const rightAccepted = await service.captureRegion(session, {
        monitorId: scaledMonitorId,
        region: {
          x: rightEdgeStart.x,
          y: rightEdgeStart.y,
          width: onePx,
          height: onePx,
        },
      });
      expect(rightAccepted.ok).toBe(true);

      // Bottom edge final pixel (0, 1079)
      const bottomEdgeStart = capturePixelToLogical(fullCapture, {
        x: 0,
        y: 1079,
      });
      const bottomAccepted = await service.captureRegion(session, {
        monitorId: scaledMonitorId,
        region: {
          x: bottomEdgeStart.x,
          y: bottomEdgeStart.y,
          width: onePx,
          height: onePx,
        },
      });
      expect(bottomAccepted.ok).toBe(true);
      expect(capturedRegions).toHaveLength(2);

      // One pixel further past right edge and bottom edge -> out-of-bounds
      const rightExcluded = capturePixelToLogical(fullCapture, {
        x: 1920,
        y: 0,
      });
      const bottomExcluded = capturePixelToLogical(fullCapture, {
        x: 0,
        y: 1080,
      });
      for (const outRegion of [
        {
          x: rightEdgeStart.x,
          y: rightEdgeStart.y,
          width: onePx * 2,
          height: onePx,
        },
        {
          x: rightExcluded.x,
          y: rightExcluded.y,
          width: onePx,
          height: onePx,
        },
        {
          x: bottomEdgeStart.x,
          y: bottomEdgeStart.y,
          width: onePx,
          height: onePx * 2,
        },
        {
          x: bottomExcluded.x,
          y: bottomExcluded.y,
          width: onePx,
          height: onePx,
        },
      ]) {
        const res = await service.captureRegion(session, {
          monitorId: scaledMonitorId,
          region: outRegion,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('out-of-bounds');
          expect(res.error.operation).toBe('captureRegion');
        }
      }
      expect(capturedRegions).toHaveLength(2);
    });
  });

  describe('host-issued monitor IDs, 16-monitor cap, and sentinel isolation', () => {
    it('strips nativeId and extra properties, keeps stable IDs across reorder, and returns monitor-not-found after removal', async () => {
      const observedFailures: DesktopOperation[] = [];
      let currentMonitors: readonly BackendMonitor[] = [
        {
          ...makeBackendMonitor(SENTINEL, true, 0),
          ...({ name: SENTINEL, secretExtra: SENTINEL_B64 } as object),
        },
        makeBackendMonitor(SENTINEL_B64, false, 1000),
      ];
      const backend = createFakeBackend({
        async listMonitors() {
          return { ok: true, value: currentMonitors };
        },
      });
      const service = new DesktopControlService(backend, 'linux', (op) => {
        observedFailures.push(op);
      });

      const listed = await service.listMonitors(session);
      expect(listed.ok).toBe(true);
      const serialized = JSON.stringify(listed);
      expect(serialized).not.toContain(SENTINEL);
      expect(serialized).not.toContain(SENTINEL_B64);
      expect(serialized).not.toContain('name');
      expect(serialized).not.toContain('secretExtra');
      if (listed.ok) {
        expect(listed.value.map((m) => m.id)).toEqual([
          SENTINEL_MONITOR_ID,
          SENTINEL_B64_MONITOR_ID,
        ]);
      }

      const captured = await service.captureScreen(session, {
        monitorId: SENTINEL_B64_MONITOR_ID,
      });
      expect(captured.ok).toBe(true);
      expect(backend.lastCapturedNativeId).toBe(SENTINEL_B64);
      expect(JSON.stringify(captured)).not.toContain(SENTINEL);
      expect(JSON.stringify(captured)).not.toContain(SENTINEL_B64);
      if (captured.ok) {
        expect(captured.value.monitorId).toBe(SENTINEL_B64_MONITOR_ID);
      }

      // Reorder backend monitors between calls: same public id must address the same display.
      currentMonitors = [
        makeBackendMonitor(SENTINEL_B64, false, 1000),
        makeBackendMonitor(SENTINEL, true, 0),
      ];
      const reorderedList = await service.listMonitors(session);
      expect(reorderedList.ok).toBe(true);
      if (reorderedList.ok) {
        expect(reorderedList.value.map((m) => m.id)).toEqual([
          SENTINEL_B64_MONITOR_ID,
          SENTINEL_MONITOR_ID,
        ]);
      }
      const reorderedCapture = await service.captureScreen(session, {
        monitorId: SENTINEL_B64_MONITOR_ID,
      });
      expect(reorderedCapture.ok).toBe(true);
      expect(backend.lastCapturedNativeId).toBe(SENTINEL_B64);
      if (reorderedCapture.ok) {
        expect(reorderedCapture.value.monitorId).toBe(SENTINEL_B64_MONITOR_ID);
      }
      const reorderedPrimaryRegion = await service.captureRegion(session, {
        monitorId: SENTINEL_MONITOR_ID,
        region: { x: 1, y: 0, width: 2, height: 2 },
      });
      expect(reorderedPrimaryRegion.ok).toBe(true);
      expect(backend.lastCapturedNativeId).toBe(SENTINEL);
      if (reorderedPrimaryRegion.ok) {
        expect(reorderedPrimaryRegion.value.monitorId).toBe(
          SENTINEL_MONITOR_ID,
        );
      }

      // Remove SENTINEL_B64 monitor; its id must now report monitor-not-found.
      currentMonitors = [makeBackendMonitor(SENTINEL, true, 0)];
      const missing = await service.captureScreen(session, {
        monitorId: SENTINEL_B64_MONITOR_ID,
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe('monitor-not-found');
        expect(JSON.stringify(missing)).not.toContain(SENTINEL);
        expect(JSON.stringify(missing)).not.toContain(SENTINEL_B64);
      }
      expect(observedFailures).toEqual([]);
    });

    it('caps monitors at 16 and validates primary uniqueness before the cut', async () => {
      const seventeenWithSinglePrimaryAtEnd: BackendMonitor[] = Array.from(
        { length: 17 },
        (_, i) => makeBackendMonitor(`native-${i}`, i === 16, i * 1000),
      );
      const seventeenWithTwoPrimaries: BackendMonitor[] = Array.from(
        { length: 17 },
        (_, i) =>
          makeBackendMonitor(`native-${i}`, i === 0 || i === 16, i * 1000),
      );

      let list = seventeenWithSinglePrimaryAtEnd;
      const backend = createFakeBackend({
        async listMonitors() {
          return { ok: true, value: list };
        },
      });
      const service = new DesktopControlService(backend, 'linux');

      const capped = await service.listMonitors(session);
      expect(capped.ok).toBe(true);
      if (capped.ok) {
        expect(capped.value).toHaveLength(16);
        expect(capped.value[0].id).toBe(deriveMonitorId('native-0'));
        expect(capped.value[15].id).toBe(deriveMonitorId('native-16'));
        expect(capped.value[15].isPrimary).toBe(true);
        expect(capped.value.filter((m) => m.isPrimary)).toHaveLength(1);
      }

      const overCap = await service.captureScreen(session, {
        monitorId: deriveMonitorId('native-15'),
      });
      expect(overCap.ok).toBe(false);
      if (!overCap.ok) {
        expect(overCap.error.code).toBe('monitor-not-found');
      }

      list = seventeenWithTwoPrimaries;
      const invalidPrimaries = await service.listMonitors(session);
      expect(invalidPrimaries.ok).toBe(false);
      if (!invalidPrimaries.ok) {
        expect(invalidPrimaries.error.code).toBe('backend-failure');
      }
    });

    it('keeps the 18th primary monitor in original order when cutting 20 monitors to 16', async () => {
      const twentyWithPrimaryAt18th: BackendMonitor[] = Array.from(
        { length: 20 },
        (_, i) => makeBackendMonitor(`native-${i}`, i === 17, i * 1000),
      );
      const backend = createFakeBackend({
        async listMonitors() {
          return { ok: true, value: twentyWithPrimaryAt18th };
        },
      });
      const service = new DesktopControlService(backend, 'linux');

      const listed = await service.listMonitors(session);
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.value).toHaveLength(16);
        expect(listed.value.map((m) => m.id)).toEqual([
          ...Array.from({ length: 15 }, (_, i) =>
            deriveMonitorId(`native-${i}`),
          ),
          deriveMonitorId('native-17'),
        ]);
        expect(listed.value.map((m) => m.bounds.x)).toEqual([
          ...Array.from({ length: 15 }, (_, i) => i * 1000),
          17_000,
        ]);
        expect(listed.value.filter((m) => m.isPrimary)).toHaveLength(1);
        expect(listed.value[15].isPrimary).toBe(true);
      }

      const primaryCapture = await service.captureScreen(session, {
        monitorId: deriveMonitorId('native-17'),
      });
      expect(primaryCapture.ok).toBe(true);
      expect(backend.lastCapturedNativeId).toBe('native-17');

      const overCap = await service.captureScreen(session, {
        monitorId: deriveMonitorId('native-15'),
      });
      expect(overCap.ok).toBe(false);
      if (!overCap.ok) {
        expect(overCap.error.code).toBe('monitor-not-found');
      }

      const onPrimary = await service.movePointer(session, {
        point: { x: 17_010, y: 10 },
      });
      expect(onPrimary.ok).toBe(true);

      const onDropped16th = await service.movePointer(session, {
        point: { x: 15_010, y: 10 },
      });
      expect(onDropped16th.ok).toBe(false);
      if (!onDropped16th.ok) {
        expect(onDropped16th.error.code).toBe('out-of-bounds');
      }
    });
  });

  describe('backend failure normalization and sentinel protection', () => {
    it('normalizes thrown errors, throwing name getters, and throwing callbacks without leaking text', async () => {
      const failedOps: DesktopOperation[] = [];
      let mode: 'throw-error' | 'throw-getter' | 'bad-raster' | 'healthy' =
        'throw-error';

      const poisonedNonError = {};
      Object.defineProperty(poisonedNonError, 'name', {
        get() {
          throw new Error(`getter-${SENTINEL}`);
        },
      });

      const backend = createFakeBackend({
        async typeText() {
          if (mode === 'throw-error') {
            const err = new Error(`${SENTINEL} ${SENTINEL_B64}`);
            err.name = `Name-${SENTINEL}`;
            err.stack = `Stack-${SENTINEL_B64}`;
            throw err;
          }
          if (mode === 'throw-getter') {
            throw poisonedNonError;
          }
          return { ok: true, value: undefined };
        },
        async captureScreen() {
          if (mode === 'bad-raster') {
            return {
              ok: true,
              value: {
                raster: { x: 1000, y: 0, width: 600, height: 100 },
                mimeType: 'image/png',
                data: new Uint8Array([1]),
              },
            };
          }
          return {
            ok: true,
            value: {
              raster: { x: 0, y: 0, width: 1500, height: 1200 },
              mimeType: 'image/png',
              data: new Uint8Array([1]),
            },
          };
        },
      });

      const service = new DesktopControlService(backend, 'linux', (op) => {
        failedOps.push(op);
        throw new Error(`callback-${SENTINEL}`);
      });

      const errRes = await service.typeText(session, { text: 'hello' });
      expect(errRes.ok).toBe(false);
      if (!errRes.ok) {
        expect(errRes.error.code).toBe('backend-failure');
        expect(errRes.error.operation).toBe('typeText');
        expect(errRes.error.message).not.toContain(SENTINEL);
        expect(errRes.error.message).not.toContain(SENTINEL_B64);
      }

      mode = 'throw-getter';
      const getterRes = await service.typeText(session, { text: 'hello' });
      expect(getterRes.ok).toBe(false);
      if (!getterRes.ok) {
        expect(getterRes.error.code).toBe('backend-failure');
      }

      mode = 'bad-raster';
      const rasterRes = await service.captureScreen(session, {
        monitorId: SENTINEL_MONITOR_ID,
      });
      expect(rasterRes.ok).toBe(false);
      if (!rasterRes.ok) {
        expect(rasterRes.error.code).toBe('backend-failure');
      }

      expect(failedOps).toEqual(['typeText', 'typeText', 'captureScreen']);

      // Subsequent healthy call succeeds.
      mode = 'healthy';
      expect(await service.typeText(session, { text: 'ok' })).toEqual({
        ok: true,
        value: undefined,
      });
    });

    it('rejects duplicate nativeId, hash collisions, zero primary monitors, and oversized monitors as backend-failure', async () => {
      const badMonitorLists: BackendMonitor[][] = [
        [],
        [
          makeBackendMonitor(SENTINEL, true, 0),
          makeBackendMonitor(SENTINEL, false, 1000),
        ],
        [
          makeBackendMonitor('costarring', true, 0),
          makeBackendMonitor('liquid', false, 1000),
        ],
        [
          makeBackendMonitor('a', false, 0),
          makeBackendMonitor('b', false, 1000),
        ],
        [
          {
            nativeId: 'big',
            isPrimary: true,
            bounds: { x: 0, y: 0, width: 1_000_001, height: 800 },
            physicalSize: { width: 1000, height: 800 },
            scaleFactor: 1,
          },
        ],
      ];

      for (const monitors of badMonitorLists) {
        const observed: DesktopOperation[] = [];
        const backend = createFakeBackend({
          async listMonitors() {
            return { ok: true, value: monitors };
          },
        });
        const service = new DesktopControlService(backend, 'linux', (op) => {
          observed.push(op);
        });
        const res = await service.listMonitors(session);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('backend-failure');
          expect(res.error.message).toBe(
            'Desktop control backend operation failed.',
          );
          expect(res.error.message).not.toContain(SENTINEL);
          expect(res.error.message).not.toContain('costarring');
          expect(res.error.message).not.toContain('liquid');
        }
        expect(observed).toEqual(['listMonitors']);
      }
    });

    it('rejects fractional physical dimensions before forwarding any operation while keeping fractional logical bounds', async () => {
      for (const badPhysical of [
        { width: 0.5, height: 800 },
        { width: 1500, height: 1200.25 },
      ]) {
        const backend = createFakeBackend({
          async listMonitors() {
            return {
              ok: true,
              value: [
                {
                  nativeId: 'fractional-phys',
                  isPrimary: true,
                  bounds: { x: 0, y: 0, width: 1000, height: 800 },
                  physicalSize: badPhysical,
                  scaleFactor: 1.25,
                },
              ],
            };
          },
        });
        const service = new DesktopControlService(backend, 'linux');

        const fractionalPhysId = deriveMonitorId('fractional-phys');
        const listRes = await service.listMonitors(session);
        const screenRes = await service.captureScreen(session, {
          monitorId: fractionalPhysId,
        });
        const regionRes = await service.captureRegion(session, {
          monitorId: fractionalPhysId,
          region: {
            x: 0,
            y: 0,
            width: 10,
            height: 10,
          },
        });
        const moveRes = await service.movePointer(session, {
          point: { x: 10, y: 10 },
        });
        const dragRes = await service.drag(session, {
          button: 'left',
          path: [
            { x: 10, y: 10 },
            { x: 20, y: 20 },
          ],
        });

        for (const res of [listRes, screenRes, regionRes, moveRes, dragRes]) {
          expect(res.ok).toBe(false);
          if (!res.ok) {
            expect(res.error.code).toBe('backend-failure');
          }
        }
        expect(backend.calls.captureScreen).toBe(0);
        expect(backend.calls.captureRegion).toBe(0);
        expect(backend.calls.movePointer).toBe(0);
        expect(backend.calls.drag).toBe(0);
      }

      const fractionalLogicalBackend = createFakeBackend({
        async listMonitors() {
          return {
            ok: true,
            value: [
              {
                nativeId: 'fractional-logical',
                isPrimary: true,
                bounds: { x: -1280.5, y: 0.25, width: 1366.4, height: 768.8 },
                physicalSize: { width: 1708, height: 961 },
                scaleFactor: 1.25,
              },
            ],
          };
        },
      });
      const validService = new DesktopControlService(
        fractionalLogicalBackend,
        'linux',
      );
      const validList = await validService.listMonitors(session);
      expect(validList.ok).toBe(true);
      if (validList.ok) {
        expect(validList.value[0].bounds).toEqual({
          x: -1280.5,
          y: 0.25,
          width: 1366.4,
          height: 768.8,
        });
        expect(validList.value[0].physicalSize).toEqual({
          width: 1708,
          height: 961,
        });
      }
    });

    it('swallows rejections from an async onBackendFailure observer and lets subsequent calls succeed', async () => {
      let shouldFail = true;
      const observedOps: DesktopOperation[] = [];
      const backend = createFakeBackend({
        async typeText() {
          if (shouldFail) {
            return { ok: false, code: 'backend-failure' };
          }
          return { ok: true, value: undefined };
        },
      });

      const service = new DesktopControlService(
        backend,
        'linux',
        async (op) => {
          observedOps.push(op);
          throw new Error(`async-observer-${SENTINEL}`);
        },
      );

      const errRes = await service.typeText(session, { text: 'hello' });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(errRes.ok).toBe(false);
      if (!errRes.ok) {
        expect(errRes.error.code).toBe('backend-failure');
        expect(errRes.error.message).not.toContain(SENTINEL);
      }
      expect(observedOps).toEqual(['typeText']);

      shouldFail = false;
      expect(await service.typeText(session, { text: 'ok' })).toEqual({
        ok: true,
        value: undefined,
      });
    });

    it('returns fixed invalid-argument without rejecting when argument getters throw on all eight parameterized methods', async () => {
      const backend = createFakeBackend();
      const service = new DesktopControlService(backend, 'linux');

      const throwingObject = <T>(key: string): T => {
        const obj: Record<string, unknown> = {};
        Object.defineProperty(obj, key, {
          get() {
            throw new Error(`arg-getter-${SENTINEL}`);
          },
        });
        return obj as T;
      };

      // A getter written in the literal stays enumerable and reaches the service.
      const badRegionParams = {
        monitorId: SENTINEL_MONITOR_ID,
        get region(): LogicalRect {
          throw new Error(`arg-getter-${SENTINEL}`);
        },
      };
      const badDragNested = {
        button: 'left' as const,
        path: [throwingObject<{ x: number; y: number }>('x'), { x: 20, y: 20 }],
      };

      const invalidCases: Array<{
        op: Exclude<DesktopOperation, 'listMonitors'>;
        runBad: () => Promise<{
          ok: boolean;
          error?: { code: string; operation: string; message: string };
        }>;
        runHealthy: () => Promise<{ ok: boolean }>;
      }> = [
        {
          op: 'captureScreen',
          runBad: () =>
            service.captureScreen(session, throwingObject('monitorId')),
          runHealthy: () =>
            service.captureScreen(session, { monitorId: SENTINEL_MONITOR_ID }),
        },
        {
          op: 'captureRegion',
          runBad: () => service.captureRegion(session, badRegionParams),
          runHealthy: () =>
            service.captureRegion(session, {
              monitorId: SENTINEL_MONITOR_ID,
              region: { x: 0, y: 0, width: 10, height: 10 },
            }),
        },
        {
          op: 'movePointer',
          runBad: () => service.movePointer(session, throwingObject('point')),
          runHealthy: () =>
            service.movePointer(session, { point: { x: 10, y: 10 } }),
        },
        {
          op: 'click',
          runBad: () => service.click(session, throwingObject('button')),
          runHealthy: () =>
            service.click(session, { button: 'left', clickCount: 1 }),
        },
        {
          op: 'scroll',
          runBad: () => service.scroll(session, throwingObject('deltaX')),
          runHealthy: () => service.scroll(session, { deltaX: 0, deltaY: -10 }),
        },
        {
          op: 'drag',
          runBad: () => service.drag(session, badDragNested),
          runHealthy: () =>
            service.drag(session, {
              button: 'left',
              path: [
                { x: 10, y: 10 },
                { x: 20, y: 20 },
              ],
            }),
        },
        {
          op: 'pressKeys',
          runBad: () => service.pressKeys(session, throwingObject('keys')),
          runHealthy: () => service.pressKeys(session, { keys: ['Enter'] }),
        },
        {
          op: 'typeText',
          runBad: () => service.typeText(session, throwingObject('text')),
          runHealthy: () => service.typeText(session, { text: 'healthy' }),
        },
      ];

      for (const testCase of invalidCases) {
        const badRes = await testCase.runBad();
        expect(badRes.ok).toBe(false);
        if (!badRes.ok && badRes.error) {
          expect(badRes.error.code).toBe('invalid-argument');
          expect(badRes.error.operation).toBe(testCase.op);
          expect(badRes.error.message).not.toContain(SENTINEL);
          expect(badRes.error.message).toBe(
            'Invalid arguments for desktop control operation.',
          );
        }
        expect(backend.calls[testCase.op]).toBe(0);

        const healthyRes = await testCase.runHealthy();
        expect(healthyRes.ok).toBe(true);
        expect(backend.calls[testCase.op]).toBe(1);
      }
    });
  });
});
