import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BackendCapability,
  BackendCapture,
  BackendMonitor,
  BackendResult,
  ClickParams,
  DesktopActiveWindow,
  DesktopApprovalGuardProbe,
  DesktopAuditEntry,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopGateDecision,
  DesktopGrantGate,
  DesktopGrantPort,
  DesktopGrantSource,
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
import { DesktopAuditLog } from './desktop-audit-log';
import {
  DesktopControlService,
  type DesktopControlServiceOptions,
} from './desktop-control.service';
import * as grantGateModule from './desktop-grant-gate';
import { DesktopGrantService } from './desktop-grant.service';
import { formatUnsupportedReason } from './messages';
import { deriveMonitorId } from './monitor-id';
import {
  DESKTOP_AUDIT_OUTCOMES,
  DESKTOP_COORDINATE_OPERATIONS,
  DESKTOP_GRANT_REFUSAL_REASONS,
  DESKTOP_OPERATIONS,
  DESKTOP_OPERATION_CLASSES,
  DESKTOP_POINTER_OPERATIONS,
  DESKTOP_RECOVERY_HINTS,
  DESKTOP_WAITING_APPROVAL_KINDS,
} from './operations';
import { toSessionHandle } from './session-handle';

const DESKTOP_SOURCE: DesktopGrantSource = { kind: 'desktop' };
const READY_PROBE: DesktopApprovalGuardProbe = { isReady: () => true };

function createNoopAuditLog(): DesktopAuditWriter {
  return { append: async () => undefined };
}

function createGrantedControlService(
  backend: DesktopBackend,
  platform: 'linux' | 'win32' | 'darwin' | 'other',
  session: SessionHandle,
  options?: Partial<DesktopControlServiceOptions>,
): {
  readonly service: DesktopControlService;
  readonly grantService: DesktopGrantService;
} {
  const auditLog = options?.auditLog ?? createNoopAuditLog();
  const grantService = new DesktopGrantService({
    backend,
    approvalGuardProbe: READY_PROBE,
    auditLog,
    idleTimeoutMs: 600_000,
    now: options?.now,
  });
  const ch = grantService.requestChallenge(
    { session, sessionGeneration: 1, classes: ['capture', 'input'] },
    DESKTOP_SOURCE,
  );
  if (!ch.ok) throw new Error(`requestChallenge failed: ${ch.refusal.reason}`);
  const ans = grantService.answerChallenge(
    {
      challengeId: ch.value.challengeId,
      session,
      sessionGeneration: 1,
      classes: ['capture', 'input'],
      epoch: ch.value.epoch,
    },
    DESKTOP_SOURCE,
  );
  if (!ans.ok) throw new Error(`answerChallenge failed: ${ans.refusal.reason}`);
  const service = new DesktopControlService(
    backend,
    platform,
    grantService.asGate(),
    {
      getSessionGeneration: (s) => grantService.getSessionGeneration(s),
      ...options,
      auditLog,
    },
  );
  return { service, grantService };
}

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
    async readActiveWindow(): Promise<BackendResult<DesktopActiveWindow>> {
      return { ok: false, code: 'unsupported' };
    },
    async closeSession(): Promise<BackendResult<void>> {
      return { ok: true, value: undefined };
    },
    async drainInput(): Promise<BackendResult<void>> {
      return { ok: true, value: undefined };
    },
    ...overrides,
  };

  return backend;
}

describe('DesktopControlService', () => {
  const session = toSessionHandle('sess-123');

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('happy path for every operation', () => {
    it('executes all 9 operations successfully and returns copied results', async () => {
      const backend = createFakeBackend();
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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
      const { service } = createGrantedControlService(
        backend,
        'win32',
        session,
      );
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
      const { service } = createGrantedControlService(
        backend,
        'darwin',
        session,
      );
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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );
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
      const { service } = createGrantedControlService(
        backend,
        'other',
        session,
      );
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
    it('checks effective capability before arguments on a consented session', async () => {
      const backend = createFakeBackend({
        async getCapabilities() {
          return {
            ...allSupportedCapabilities(),
            click: 'not-implemented',
          };
        },
      });
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );
      const res = await service.click(session, {
        button: 'left',
        clickCount: 99,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('unsupported');
      }
      expect(backend.calls.click).toBe(0);
    });

    it('rejects unconsented/blank session handles before any backend call', async () => {
      let capabilityCalls = 0;
      const backend = createFakeBackend({
        async getCapabilities() {
          capabilityCalls += 1;
          return allSupportedCapabilities();
        },
      });
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );
      const res = await service.click(toSessionHandle('   '), {
        button: 'left',
        clickCount: 99,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('consent-required');
      }
      expect(capabilityCalls).toBe(0);
      expect(backend.calls.click).toBe(0);
    });

    it('validates argument bounds without calling backend', async () => {
      const backend = createFakeBackend();
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );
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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
        {
          onBackendFailure: (op) => {
            observedFailures.push(op);
          },
        },
      );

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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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

      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
        {
          onBackendFailure: (op) => {
            failedOps.push(op);
            throw new Error(`callback-${SENTINEL}`);
          },
        },
      );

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
        const { service } = createGrantedControlService(
          backend,
          'linux',
          session,
          {
            onBackendFailure: (op) => {
              observed.push(op);
            },
          },
        );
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
        const { service } = createGrantedControlService(
          backend,
          'linux',
          session,
        );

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
      const { service: validService } = createGrantedControlService(
        fractionalLogicalBackend,
        'linux',
        session,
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

      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
        {
          onBackendFailure: async (op) => {
            observedOps.push(op);
            throw new Error(`async-observer-${SENTINEL}`);
          },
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
      const { service } = createGrantedControlService(
        backend,
        'linux',
        session,
      );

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

  describe('gate enforcement, revocation race, audit integration, and echo secret isolation', () => {
    function grantSession(
      grantService: DesktopGrantService,
      targetSession: SessionHandle,
      classes: readonly ('capture' | 'input')[] = ['capture', 'input'],
    ): { readonly sessionLabel: string; readonly agentId: string } {
      const challenge = grantService.requestChallenge(
        {
          session: targetSession,
          sessionGeneration: 1,
          classes,
          agentName: 'Agent',
        },
        DESKTOP_SOURCE,
      );
      if (!challenge.ok) {
        throw new Error(`requestChallenge failed: ${challenge.refusal.reason}`);
      }
      const answer = grantService.answerChallenge(
        {
          challengeId: challenge.value.challengeId,
          session: targetSession,
          sessionGeneration: 1,
          classes,
          epoch: challenge.value.epoch,
        },
        DESKTOP_SOURCE,
      );
      if (!answer.ok) {
        throw new Error(`answerChallenge failed: ${answer.refusal.reason}`);
      }
      return {
        sessionLabel: answer.value.sessionLabel,
        agentId: answer.value.agentId,
      };
    }

    it.each([
      'movePointer',
      'drag',
      'click',
      'scroll',
      'pressKeys',
      'typeText',
    ] as const)(
      'reports completed %s as successful after the idle deadline without confirming the pointer',
      async (operation) => {
        let nowMs = 0;
        const session = toSessionHandle('completed-input');
        const completeInput = jest.fn(async () => {
          nowMs = 101;
          return { ok: true as const, value: undefined };
        });
        const backend = createFakeBackend({ [operation]: completeInput });
        const grantService = new DesktopGrantService({
          backend,
          approvalGuardProbe: READY_PROBE,
          auditLog: createNoopAuditLog(),
          now: () => nowMs,
          idleTimeoutMs: 100,
        });
        grantSession(grantService, session, ['input']);
        const confirmPointerTarget = jest.fn();
        const authorize = grantGateModule.authorizeGateOperation;
        const authSpy = jest
          .spyOn(grantGateModule, 'authorizeGateOperation')
          .mockImplementation(async (...args) => {
            const auth = await authorize(...args);
            return auth.ok ? { ...auth, confirmPointerTarget } : auth;
          });
        const service = new DesktopControlService(
          backend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog: createNoopAuditLog(),
            now: () => nowMs,
          },
        );
        try {
          const operations = {
            movePointer: () =>
              service.movePointer(session, { point: { x: 10, y: 10 } }),
            drag: () =>
              service.drag(session, {
                button: 'left',
                path: [
                  { x: 10, y: 10 },
                  { x: 20, y: 20 },
                ],
              }),
            click: () =>
              service.click(session, { button: 'left', clickCount: 1 }),
            scroll: () => service.scroll(session, { deltaX: 0, deltaY: 10 }),
            pressKeys: () => service.pressKeys(session, { keys: ['Enter'] }),
            typeText: () => service.typeText(session, { text: 'hello' }),
          };
          await expect(operations[operation]()).resolves.toEqual({
            ok: true,
            value: undefined,
          });
          expect(completeInput).toHaveBeenCalledTimes(1);
          expect(confirmPointerTarget).not.toHaveBeenCalled();
        } finally {
          authSpy.mockRestore();
          await grantService.revoke('user-stop');
        }
      },
    );

    it('keeps an operation valid when another one renewed the grant while it waited', async () => {
      let nowMs = 1_000_000;
      const session = toSessionHandle('sess-renew');
      const clicks: string[] = [];
      const backend = createFakeBackend({
        async click() {
          clicks.push('click');
          return { ok: true, value: undefined };
        },
      });
      const grantService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        now: () => nowMs,
        idleTimeoutMs: 1_000,
      });
      grantSession(grantService, session, ['input']);
      // The audit write of the first operation waits; the second one does not.
      let releaseFirstAudit: () => void = () => undefined;
      let audits = 0;
      const service = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            async append() {
              if (audits++ > 0) return;
              await new Promise<void>((resolve) => {
                releaseFirstAudit = resolve;
              });
            },
          },
          now: () => nowMs,
        },
      );
      const first = service.click(session, { button: 'left', clickCount: 1 });
      await Promise.resolve();
      nowMs += 500;
      // The second operation renews the idle deadline to nowMs + 1000.
      await expect(
        service.click(session, { button: 'left', clickCount: 1 }),
      ).resolves.toMatchObject({ ok: true });
      // Past the deadline that the first operation saw, inside the renewed one.
      nowMs += 700;
      releaseFirstAudit();
      await expect(first).resolves.toMatchObject({ ok: true });
      await grantService.revoke('user-stop');
    });

    it('throws if constructed without a DesktopGrantGate, with a full port, or with a structural/mutable substitute (type and runtime)', () => {
      const backend = createFakeBackend();
      expect(
        () =>
          new (
            DesktopControlService as unknown as new (
              b: DesktopBackend,
              p: 'linux',
            ) => DesktopControlService
          )(backend, 'linux'),
      ).toThrow(/DesktopGrantGate/);

      const grantService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      const portRef: DesktopGrantPort = grantService;
      // @ts-expect-error DesktopGrantPort must NOT satisfy DesktopGrantGate
      const _portAsGate: DesktopGrantGate = portRef;
      void _portAsGate;

      const _fabricatedBrandGate: DesktopGrantGate = {
        // @ts-expect-error Public string brand literal must NOT satisfy sealed DesktopGrantGate
        __desktopGrantGateBrand: 'DesktopGrantGate',
        async authorize() {
          return { ok: false, reason: 'revoked', message: 'revoked' };
        },
      };
      void _fabricatedBrandGate;

      expect(
        () =>
          new DesktopControlService(
            backend,
            'linux',
            grantService as unknown as DesktopGrantGate,
            {
              auditLog: createNoopAuditLog(),
              getSessionGeneration: () => 1,
            },
          ),
      ).toThrow(/DesktopGrantGate/);

      const fabricated = {
        __desktopGrantGateBrand: 'DesktopGrantGate',
        async authorize(): Promise<DesktopGateDecision> {
          return { ok: false, reason: 'revoked', message: 'revoked' };
        },
      };
      expect(
        () =>
          new DesktopControlService(
            backend,
            'linux',
            fabricated as unknown as DesktopGrantGate,
            {
              auditLog: createNoopAuditLog(),
              getSessionGeneration: () => 1,
            },
          ),
      ).toThrow(/DesktopGrantGate/);
      expect(
        () =>
          new DesktopControlService(
            backend,
            'linux',
            Object.freeze(fabricated) as unknown as DesktopGrantGate,
            {
              auditLog: createNoopAuditLog(),
              getSessionGeneration: () => 1,
            },
          ),
      ).toThrow(/DesktopGrantGate/);
    });

    it('fails closed before any backend call when auditLog is missing, rejects, returns void, or hangs past auditTimeoutMs', async () => {
      let capCalls = 0;
      const backend = createFakeBackend({
        async getCapabilities() {
          capCalls += 1;
          return allSupportedCapabilities();
        },
      });
      const grantService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      grantSession(grantService, session, ['input']);

      const missingService = new (
        DesktopControlService as unknown as new (
          b: DesktopBackend,
          p: 'linux',
          g: DesktopGrantGate,
          opts: Record<string, unknown>,
        ) => DesktopControlService
      )(backend, 'linux', grantService.asGate(), {});

      const missingRes = await missingService.click(session, {
        button: 'left',
        clickCount: 1,
      });
      expect(missingRes).toMatchObject({
        ok: false,
        error: { code: 'backend-failure' },
      });
      expect(capCalls).toBe(0);
      expect(backend.calls.click).toBe(0);

      // Non-Promise void writer fails closed with zero backend calls.
      const voidService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            append: (() =>
              undefined) as unknown as DesktopAuditWriter['append'],
          },
        },
      );
      expect(
        await voidService.click(session, { button: 'left', clickCount: 1 }),
      ).toMatchObject({ ok: false, error: { code: 'backend-failure' } });
      expect(capCalls).toBe(0);
      expect(backend.calls.click).toBe(0);

      // Rejected Promise writer fails closed with zero backend calls.
      const rejectService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            async append() {
              throw new Error('ECHO-SECRET-123 async reject');
            },
          },
        },
      );
      const rejectRes = await rejectService.click(session, {
        button: 'left',
        clickCount: 1,
      });
      expect(rejectRes).toMatchObject({
        ok: false,
        error: { code: 'backend-failure' },
      });
      expect(JSON.stringify(rejectRes)).not.toContain('ECHO-SECRET-123');
      expect(capCalls).toBe(0);
      expect(backend.calls.click).toBe(0);

      // Hanging audit write past auditTimeoutMs fails closed with zero backend calls.
      jest.useFakeTimers();
      const hangService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            append: () => new Promise<void>(() => undefined),
          },
          auditTimeoutMs: 100,
        },
      );
      const hangPromise = hangService.click(session, {
        button: 'left',
        clickCount: 1,
      });
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      jest.advanceTimersByTime(100);
      expect(await hangPromise).toMatchObject({
        ok: false,
        error: { code: 'backend-failure' },
      });
      expect(capCalls).toBe(0);
      expect(backend.calls.click).toBe(0);
    });

    it.each(DESKTOP_OPERATIONS)(
      'table-tests %s event ordering (audit -> getCapabilities -> [listMonitors] -> backend) and gate denial with zero backend calls',
      async (op) => {
        const events: string[] = [];
        const baseBackend = createFakeBackend();
        const auditLog: DesktopAuditWriter = {
          async append(entry) {
            events.push(`audit:${entry.operation}:${entry.outcome}`);
          },
        };
        const wrappedBackend: DesktopBackend = {
          ...baseBackend,
          async getCapabilities(sig) {
            events.push('backend:getCapabilities');
            return baseBackend.getCapabilities(sig);
          },
          async listMonitors(s, sig) {
            events.push('backend:listMonitors');
            return baseBackend.listMonitors(s, sig);
          },
          async captureScreen(s, m, sig) {
            events.push('backend:captureScreen');
            return baseBackend.captureScreen(s, m, sig);
          },
          async captureRegion(s, m, r, sig) {
            events.push('backend:captureRegion');
            return baseBackend.captureRegion(s, m, r, sig);
          },
          async movePointer(s, p, m, sig) {
            events.push('backend:movePointer');
            return baseBackend.movePointer(s, p, m, sig);
          },
          async click(s, p, sig) {
            events.push('backend:click');
            return baseBackend.click(s, p, sig);
          },
          async scroll(s, p, sig) {
            events.push('backend:scroll');
            return baseBackend.scroll(s, p, sig);
          },
          async drag(s, p, m, sig) {
            events.push('backend:drag');
            return baseBackend.drag(s, p, m, sig);
          },
          async pressKeys(s, p, sig) {
            events.push('backend:pressKeys');
            return baseBackend.pressKeys(s, p, sig);
          },
          async typeText(s, p, sig) {
            events.push('backend:typeText');
            return baseBackend.typeText(s, p, sig);
          },
        };

        const grantService = new DesktopGrantService({
          backend: wrappedBackend,
          approvalGuardProbe: READY_PROBE,
          auditLog,
        });
        grantSession(grantService, session, ['capture', 'input']);
        const service = new DesktopControlService(
          wrappedBackend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog,
          },
        );

        const invokeOp = (svc: DesktopControlService) => {
          switch (op) {
            case 'listMonitors':
              return svc.listMonitors(session);
            case 'captureScreen':
              return svc.captureScreen(session, {
                monitorId: SENTINEL_MONITOR_ID,
              });
            case 'captureRegion':
              return svc.captureRegion(session, {
                monitorId: SENTINEL_MONITOR_ID,
                region: { x: 1, y: 0, width: 2, height: 2 },
              });
            case 'movePointer':
              return svc.movePointer(session, { point: { x: 10, y: 10 } });
            case 'click':
              return svc.click(session, { button: 'left', clickCount: 1 });
            case 'scroll':
              return svc.scroll(session, { deltaX: 0, deltaY: 10 });
            case 'drag':
              return svc.drag(session, {
                button: 'left',
                path: [
                  { x: 10, y: 10 },
                  { x: 20, y: 20 },
                ],
              });
            case 'pressKeys':
              return svc.pressKeys(session, { keys: ['Enter'] });
            case 'typeText':
              return svc.typeText(session, { text: 'hello' });
          }
        };

        const okRes = await invokeOp(service);
        expect(okRes.ok).toBe(true);

        const usesMonitors =
          op === 'captureScreen' ||
          op === 'captureRegion' ||
          op === 'movePointer' ||
          op === 'drag';
        expect(events).toEqual([
          `audit:${op}:allowed`,
          'backend:getCapabilities',
          ...(usesMonitors ? ['backend:listMonitors'] : []),
          `backend:${op}`,
        ]);

        // Gate denial must write audit denial with ZERO backend calls (including getCapabilities).
        events.length = 0;
        await grantService.revoke('user-stop');
        const deniedRes = await invokeOp(service);
        expect(deniedRes.ok).toBe(false);
        expect(events).toEqual([`audit:${op}:revoked`]);
      },
    );

    it('prevents getCapabilities after Stop/expiry during audit or acquisition, catches gate rejections, and observes capability abort rejection', async () => {
      let nowMs = 10_000;
      const events: string[] = [];
      const auditEntries: DesktopAuditEntry[] = [];
      const backend = createFakeBackend({
        async getCapabilities() {
          events.push('getCapabilities');
          return allSupportedCapabilities();
        },
        async listMonitors(s, sig) {
          events.push('listMonitors');
          return createFakeBackend().listMonitors(s, sig);
        },
        async click() {
          events.push('click');
          return { ok: true, value: undefined };
        },
      });
      const spyAudit: DesktopAuditWriter = {
        async append(entry) {
          auditEntries.push(entry);
        },
      };
      const grantService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: spyAudit,
        now: () => nowMs,
        idleTimeoutMs: 1_000,
      });
      grantSession(grantService, session, ['capture', 'input']);

      // 1. Grant listener stopping during acquisition -> audited 'revoked' refusal, zero backend calls.
      const svcListenerStop = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: spyAudit,
          now: () => nowMs,
        },
      );
      const unsubStop = grantService.onStateChange((st) => {
        if (st.status === 'granted' && st.holder) {
          void grantService.revoke('user-stop');
        }
      });
      const listenerStopRes = await svcListenerStop.click(session, {
        button: 'left',
        clickCount: 1,
      });
      unsubStop();
      expect(listenerStopRes).toMatchObject({
        ok: false,
        error: { code: 'revoked' },
      });
      expect(events).toEqual([]);
      expect(auditEntries[auditEntries.length - 1]).toMatchObject({
        operation: 'click',
        outcome: 'revoked',
      });
      await grantService.revoke('user-stop');

      // 1b. Gate rejection is caught and audited as a fixed refusal with zero backend calls.
      const rejectSpy = jest
        .spyOn(grantGateModule, 'authorizeGateOperation')
        .mockRejectedValueOnce(new Error('ECHO-SECRET-123 gate reject'));
      const gateRejectRes = await svcListenerStop.click(session, {
        button: 'left',
        clickCount: 1,
      });
      rejectSpy.mockRestore();
      expect(gateRejectRes).toMatchObject({
        ok: false,
        error: { code: 'backend-failure' },
      });
      expect(JSON.stringify(gateRejectRes)).not.toContain('ECHO-SECRET-123');
      expect(events).toEqual([]);
      expect(auditEntries[auditEntries.length - 1]).toMatchObject({
        operation: 'click',
        outcome: 'failed',
      });

      // 1c. Denial with untrusted ECHO-SECRET-123 fields never forwards sentinel into error or auditLog.
      const echoDenialSpy = jest
        .spyOn(grantGateModule, 'authorizeGateOperation')
        .mockResolvedValueOnce({
          ok: false,
          reason: 'lease-held',
          message: 'held',
          sessionLabel: 'ECHO-SECRET-123',
          agentId: 'ECHO-SECRET-123',
          holderLabel: 'ECHO-SECRET-123',
        });
      const echoDenialRes = await svcListenerStop.click(session, {
        button: 'left',
        clickCount: 1,
      });
      echoDenialSpy.mockRestore();
      expect(echoDenialRes).toMatchObject({
        ok: false,
        error: { code: 'lease-held' },
      });
      expect(JSON.stringify(echoDenialRes)).not.toContain('ECHO-SECRET-123');
      expect(
        JSON.stringify(auditEntries[auditEntries.length - 1]),
      ).not.toContain('ECHO-SECRET-123');

      // 2. Parameter getter that calls revoke() prevents listMonitors / execute.
      const sessGetter = toSessionHandle('sess-getter');
      grantSession(grantService, sessGetter, ['capture', 'input']);
      const getterService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: createNoopAuditLog(),
          now: () => nowMs,
        },
      );
      const revokingParams = {
        get point(): { x: number; y: number } {
          void grantService.revoke('user-stop');
          return { x: 10, y: 10 };
        },
      };
      const getterRes = await getterService.movePointer(
        sessGetter,
        revokingParams,
      );
      expect(getterRes).toMatchObject({
        ok: false,
        error: { code: 'revoked' },
      });
      expect(events).toEqual(['getCapabilities']);
      await grantService.revoke('user-stop');

      // 3. Async audit writer that revokes before resolving prevents getCapabilities and execute.
      events.length = 0;
      const sessAuditRevoke = toSessionHandle('sess-audit-revoke');
      grantSession(grantService, sessAuditRevoke, ['input']);
      const revokingAuditService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            async append() {
              void grantService.revoke('user-stop');
            },
          },
          now: () => nowMs,
        },
      );
      const auditRevokeRes = await revokingAuditService.click(sessAuditRevoke, {
        button: 'left',
        clickCount: 1,
      });
      expect(auditRevokeRes).toMatchObject({
        ok: false,
        error: { code: 'revoked' },
      });
      expect(events).toEqual([]);
      await grantService.revoke('user-stop');

      // 4. Async audit writer that advances clock past idleExpiresAt prevents getCapabilities and execute.
      events.length = 0;
      const sessAuditExpire = toSessionHandle('sess-audit-expire');
      grantSession(grantService, sessAuditExpire, ['input']);
      const expiringAuditService = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: {
            async append() {
              nowMs += 2_000;
            },
          },
          now: () => nowMs,
        },
      );
      const auditExpireRes = await expiringAuditService.click(sessAuditExpire, {
        button: 'left',
        clickCount: 1,
      });
      expect(auditExpireRes).toMatchObject({
        ok: false,
        error: { code: 'expired' },
      });
      expect(events).toEqual([]);
      await grantService.revoke('user-stop');

      // 5. Synchronous revoke inside getCapabilities followed by rejection produces NO unhandled rejection and barrier waits for settlement.
      let rejectCap!: (err: Error) => void;
      let stopPromise!: ReturnType<DesktopGrantService['revoke']>;
      const sessCapRace = toSessionHandle('sess-cap-race');
      const capRaceHolder: { grant?: DesktopGrantService } = {};
      const capRaceBackend = createFakeBackend({
        async getCapabilities() {
          stopPromise =
            capRaceHolder.grant?.revoke('user-stop') ??
            Promise.resolve({ ok: true, value: undefined });
          return new Promise<
            Readonly<Record<DesktopOperation, BackendCapability>>
          >((_resolve, reject) => {
            rejectCap = reject;
          });
        },
      });
      const capRaceGrant = new DesktopGrantService({
        backend: capRaceBackend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      capRaceHolder.grant = capRaceGrant;
      grantSession(capRaceGrant, sessCapRace, ['input']);
      const capRaceSvc = new DesktopControlService(
        capRaceBackend,
        'linux',
        capRaceGrant.asGate(),
        {
          getSessionGeneration: (s) => capRaceGrant.getSessionGeneration(s),
          auditLog: createNoopAuditLog(),
        },
      );
      const capRaceOp = capRaceSvc.click(sessCapRace, {
        button: 'left',
        clickCount: 1,
      });
      for (let i = 0; i < 15 && !rejectCap; i += 1) {
        await Promise.resolve();
      }
      expect(capRaceGrant.getState().status).toBe('revoking');
      rejectCap(new Error('cap boom after abort'));
      expect(await capRaceOp).toMatchObject({
        ok: false,
        error: { code: 'revoked' },
      });
      await stopPromise;
      expect(capRaceGrant.getState().status).toBe('idle');
    });

    it('records exact effect timeline on revocation race, prevents post-abort effects, and blocks subsequent calls', async () => {
      const timeline: string[] = [];
      let resolvePendingType: ((val: BackendResult<void>) => void) | undefined;
      let resolveClose: (() => void) | undefined;

      const backend = createFakeBackend({
        async typeText(_s, _p, signal) {
          timeline.push('backend:typeText:enter');
          return new Promise<BackendResult<void>>((resolve) => {
            resolvePendingType = () => {
              if (signal?.aborted) {
                timeline.push('backend:typeText:skipped-aborted');
                resolve({ ok: false, code: 'consent-required' });
                return;
              }
              timeline.push('backend:typeText:applied');
              resolve({ ok: true, value: undefined });
            };
          });
        },
        async closeSession() {
          timeline.push('backend:closeSession:start');
          return new Promise<BackendResult<void>>((resolve) => {
            resolveClose = () => {
              timeline.push('backend:closeSession:done');
              resolve({ ok: true, value: undefined });
            };
          });
        },
      });

      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-race-'));
      try {
        const auditLog = new DesktopAuditLog({
          logsDir: path.join(root, 'audit'),
          forbiddenRoots: [path.join(root, 'ws')],
          now: () => new Date('2026-12-29T12:00:00.000Z'),
        });
        const grantService = new DesktopGrantService({
          backend,
          approvalGuardProbe: READY_PROBE,
          auditLog,
        });
        grantSession(grantService, session, ['capture', 'input']);
        const service = new DesktopControlService(
          backend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog,
          },
        );

        const opPromise = service.typeText(session, { text: 'deferred' });
        await new Promise<void>((resolve) => {
          const check = (): void => {
            if (resolvePendingType) resolve();
            else setImmediate(check);
          };
          check();
        });

        let stopResolved = false;
        timeline.push('revoke:call');
        const revokePromise = grantService.revoke('user-stop').then(() => {
          stopResolved = true;
          timeline.push('revoke:resolved');
        });
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(stopResolved).toBe(false);
        expect(timeline).toEqual(['backend:typeText:enter', 'revoke:call']);

        resolvePendingType?.({ ok: true, value: undefined });
        const raceResult = await opPromise;
        expect(raceResult).toMatchObject({
          ok: false,
          error: { code: 'revoked' },
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(stopResolved).toBe(false);
        expect(timeline).toEqual([
          'backend:typeText:enter',
          'revoke:call',
          'backend:typeText:skipped-aborted',
          'backend:closeSession:start',
        ]);

        resolveClose?.();
        await revokePromise;
        expect(stopResolved).toBe(true);
        expect(grantService.getState().status).toBe('idle');
        expect(timeline).toEqual([
          'backend:typeText:enter',
          'revoke:call',
          'backend:typeText:skipped-aborted',
          'backend:closeSession:start',
          'backend:closeSession:done',
          'revoke:resolved',
        ]);

        backend.calls.listMonitors = 0;
        const postRevoke = await service.click(session, {
          button: 'left',
          clickCount: 1,
        });
        expect(postRevoke).toMatchObject({
          ok: false,
          error: { code: 'revoked' },
        });
        expect(backend.calls.click).toBe(0);
        expect(backend.calls.listMonitors).toBe(0);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('writes one audit entry per operation (including beginHandoff as typeText) without arguments/text/capture and fails closed', async () => {
      const backend = createFakeBackend({
        async readActiveWindow() {
          return {
            ok: true,
            value: { title: 'Sign in', application: 'Browser' },
          };
        },
      });
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-audit-'));
      try {
        const logsDir = path.join(root, 'audit');
        const auditLog = new DesktopAuditLog({
          logsDir,
          forbiddenRoots: [path.join(root, 'ws')],
          now: () => new Date('2026-12-29T12:00:00.000Z'),
        });
        const grantService = new DesktopGrantService({
          backend,
          approvalGuardProbe: READY_PROBE,
          auditLog,
        });
        const { sessionLabel, agentId } = grantSession(grantService, session, [
          'capture',
          'input',
        ]);
        const service = new DesktopControlService(
          backend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog,
          },
        );

        const secretTyped = 'TOP-SECRET-VALUE-999';
        expect(await service.typeText(session, { text: secretTyped })).toEqual({
          ok: true,
          value: undefined,
        });
        expect(
          await service.captureScreen(session, {
            monitorId: SENTINEL_MONITOR_ID,
          }),
        ).toMatchObject({ ok: true });

        const handoffStart = await grantService.beginHandoff(
          session,
          1,
          DESKTOP_SOURCE,
        );
        expect(handoffStart.ok).toBe(true);
        if (handoffStart.ok) {
          grantService.resumeFromHandoff(
            handoffStart.value.handoffId,
            1,
            DESKTOP_SOURCE,
          );
          expect(await handoffStart.value.waitForOutcome()).toBe('entered');
        }

        const rawLog = fs.readFileSync(
          path.join(logsDir, 'desktop-audit-2026-12-29.jsonl'),
          'utf8',
        );
        expect(rawLog).not.toContain(secretTyped);
        expect(rawLog).not.toContain('sess-123');
        const lines = rawLog
          .trimEnd()
          .split('\n')
          .map((l) => JSON.parse(l));
        expect(lines).toEqual([
          {
            time: '2026-12-29T12:00:00.000Z',
            sessionLabel,
            agentId,
            operation: 'typeText',
            outcome: 'allowed',
          },
          {
            time: '2026-12-29T12:00:00.000Z',
            sessionLabel,
            agentId,
            operation: 'captureScreen',
            outcome: 'allowed',
          },
          {
            time: '2026-12-29T12:00:00.000Z',
            sessionLabel,
            agentId,
            operation: 'typeText',
            outcome: 'allowed',
          },
        ]);

        // Fail-closed audit writer: neither click nor handoff backend calls run.
        const failingAudit: DesktopAuditWriter = {
          async append() {
            throw new Error('ECHO-SECRET-123 disk full');
          },
        };
        const failClosedService = new DesktopControlService(
          backend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog: failingAudit,
          },
        );
        const clicksBefore = backend.calls.click;
        const refused = await failClosedService.click(session, {
          button: 'left',
          clickCount: 1,
        });
        expect(backend.calls.click).toBe(clicksBefore);
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
          expect(refused.error.code).toBe('backend-failure');
          expect(refused.error.message).not.toContain('ECHO-SECRET-123');
        }

        let drainCalled = false;
        const failGrantService = new DesktopGrantService({
          backend: {
            ...backend,
            async drainInput() {
              drainCalled = true;
              return { ok: true, value: undefined };
            },
          },
          approvalGuardProbe: READY_PROBE,
          auditLog: failingAudit,
        });
        grantSession(failGrantService, session, ['input']);
        const firstAuth = await failGrantService
          .asGate()
          .authorize(session, 'input');
        if (firstAuth.ok) firstAuth.release();
        const refusedHandoff = await failGrantService.beginHandoff(
          session,
          1,
          DESKTOP_SOURCE,
        );
        expect(drainCalled).toBe(false);
        expect(refusedHandoff).toMatchObject({
          ok: false,
          refusal: { reason: 'backend-failure' },
        });
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('never leaks ECHO-SECRET-123 from throwing or successful backend responses (including readActiveWindow) into shared projections', async () => {
      const ECHO = 'ECHO-SECRET-123';
      const secretSession = toSessionHandle(`raw-${ECHO}`);
      const secondSession = toSessionHandle(`other-${ECHO}`);
      let succeedWindowRead = false;

      const echoingBackend: DesktopBackend = {
        async getCapabilities() {
          return allSupportedCapabilities();
        },
        async listMonitors() {
          return {
            ok: true,
            value: [makeBackendMonitor(ECHO, true, 0)],
          };
        },
        async captureScreen() {
          return {
            ok: false,
            code: ECHO as unknown as 'backend-failure',
          };
        },
        async captureRegion() {
          throw new Error(ECHO);
        },
        async movePointer() {
          throw new Error(ECHO);
        },
        async click() {
          return { ok: false, code: ECHO as unknown as 'backend-failure' };
        },
        async scroll() {
          throw new Error(ECHO);
        },
        async drag() {
          throw new Error(ECHO);
        },
        async pressKeys() {
          throw new Error(ECHO);
        },
        async typeText() {
          throw new Error(ECHO);
        },
        async readActiveWindow() {
          if (succeedWindowRead) {
            return {
              ok: true,
              value: { title: `Secret - ${ECHO}`, application: ECHO },
            };
          }
          throw new Error(ECHO);
        },
        async closeSession() {
          throw new Error(ECHO);
        },
        async drainInput() {
          if (succeedWindowRead) {
            return { ok: true, value: undefined };
          }
          throw new Error(ECHO);
        },
      };

      const listenerPayloads: string[] = [];
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-echo-'));
      try {
        const logsDir = path.join(root, 'audit');
        const auditLog = new DesktopAuditLog({
          logsDir,
          forbiddenRoots: [path.join(root, 'ws')],
          now: () => new Date('2026-12-29T12:00:00.000Z'),
        });
        const grantService = new DesktopGrantService({
          backend: echoingBackend,
          approvalGuardProbe: READY_PROBE,
          auditLog,
        });
        grantService.onStateChange((state) => {
          listenerPayloads.push(JSON.stringify(state));
        });
        const service = new DesktopControlService(
          echoingBackend,
          'linux',
          grantService.asGate(),
          {
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
            auditLog,
          },
        );

        const unconsented = await service.click(secretSession, {
          button: 'left',
          clickCount: 1,
        });
        expect(JSON.stringify(unconsented)).not.toContain(ECHO);

        grantSession(grantService, secretSession, ['capture', 'input']);
        const listRes = await service.listMonitors(secretSession);
        expect(listRes.ok).toBe(true);
        expect(JSON.stringify(listRes)).not.toContain(ECHO);

        const capRes = await service.captureScreen(secretSession, {
          monitorId: deriveMonitorId(ECHO),
        });
        expect(capRes.ok).toBe(false);
        expect(JSON.stringify(capRes)).not.toContain(ECHO);

        const clickRes = await service.click(secretSession, {
          button: 'left',
          clickCount: 1,
        });
        expect(clickRes.ok).toBe(false);
        expect(JSON.stringify(clickRes)).not.toContain(ECHO);

        const leaseHeldRes = await service.click(secondSession, {
          button: 'left',
          clickCount: 1,
        });
        expect(leaseHeldRes.ok).toBe(false);
        expect(JSON.stringify(leaseHeldRes)).not.toContain(ECHO);

        const handoffFail = await grantService.beginHandoff(
          secretSession,
          1,
          DESKTOP_SOURCE,
        );
        expect(handoffFail.ok).toBe(false);
        expect(JSON.stringify(handoffFail)).not.toContain(ECHO);

        // Successful window read with sentinel title/application MUST stay out of shared state, listeners, and handoff result!
        succeedWindowRead = true;
        const handoffOk = await grantService.beginHandoff(
          secretSession,
          1,
          DESKTOP_SOURCE,
        );
        expect(handoffOk.ok).toBe(true);
        expect(JSON.stringify(handoffOk)).not.toContain(ECHO);
        expect(JSON.stringify(grantService.getState())).not.toContain(ECHO);
        const localTarget = grantService.getLocalHandoffTarget(DESKTOP_SOURCE);
        expect(localTarget).toEqual({
          ok: true,
          value: { title: `Secret - ${ECHO}`, application: ECHO },
        });

        await grantService.revoke('user-stop');
        expect(JSON.stringify(grantService.getState())).not.toContain(ECHO);
        for (const payload of listenerPayloads) {
          expect(payload).not.toContain(ECHO);
        }

        const auditText = fs.readFileSync(
          path.join(logsDir, 'desktop-audit-2026-12-29.jsonl'),
          'utf8',
        );
        expect(auditText).not.toContain(ECHO);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('enforces per-monitor capture identity after handoff (rejects empty/partial/other-monitor captures) and revokes all 9 ops on handoff timeout', async () => {
      jest.useFakeTimers();
      let nowMs = 100_000;
      let captureMode: 'full' | 'empty' | 'partial' | 'fail' | 'defer' = 'fail';
      let resolveInFlightCapture:
        ((val: BackendResult<BackendCapture>) => void) | undefined;
      let resolveInFlightInput:
        ((val: BackendResult<void>) => void) | undefined;
      let deferNextTypeText = false;
      let drainedCount = 0;

      const backend = createFakeBackend({
        async readActiveWindow() {
          return {
            ok: true,
            value: { title: 'Login', application: 'Browser' },
          };
        },
        async drainInput() {
          drainedCount += 1;
          return { ok: true, value: undefined };
        },
        async typeText() {
          if (deferNextTypeText) {
            deferNextTypeText = false;
            return new Promise<BackendResult<void>>((resolve) => {
              resolveInFlightInput = resolve;
            });
          }
          return { ok: true, value: undefined };
        },
        async captureScreen(s, m, sig) {
          if (captureMode === 'defer') {
            captureMode = 'fail';
            return new Promise<BackendResult<BackendCapture>>((resolve) => {
              resolveInFlightCapture = resolve;
            });
          }
          if (captureMode === 'empty') {
            return {
              ok: true,
              value: {
                raster: { x: 0, y: 0, width: 1500, height: 1200 },
                mimeType: 'image/png',
                data: new Uint8Array(0),
              },
            };
          }
          if (captureMode === 'partial') {
            return {
              ok: true,
              value: {
                raster: { x: 0, y: 0, width: 200, height: 200 },
                mimeType: 'image/png',
                data: new Uint8Array([1, 2]),
              },
            };
          }
          if (captureMode === 'fail') {
            return { ok: false, code: 'backend-failure' };
          }
          return createFakeBackend().captureScreen(s, m, sig);
        },
      });
      const grantService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        now: () => nowMs,
        handoffTimeoutMs: 5_000,
      });
      grantSession(grantService, session, ['capture', 'input']);
      const service = new DesktopControlService(
        backend,
        'linux',
        grantService.asGate(),
        {
          getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          auditLog: createNoopAuditLog(),
          now: () => nowMs,
        },
      );

      expect(
        await service.click(session, { button: 'left', clickCount: 1 }),
      ).toEqual({ ok: true, value: undefined });

      captureMode = 'defer';
      deferNextTypeText = true;
      const inFlightCapturePromise = service.captureScreen(session, {
        monitorId: SENTINEL_MONITOR_ID,
      });
      const inFlightInputPromise = service.typeText(session, {
        text: 'pending-before-handoff',
      });
      for (
        let i = 0;
        i < 50 && (!resolveInFlightCapture || !resolveInFlightInput);
        i += 1
      ) {
        await Promise.resolve();
      }
      expect(resolveInFlightCapture).toBeDefined();
      expect(resolveInFlightInput).toBeDefined();

      const handoffPromise = grantService.beginHandoff(
        session,
        1,
        DESKTOP_SOURCE,
      );
      for (let i = 0; i < 30; i += 1) {
        await Promise.resolve();
      }
      expect(grantService.getState().status).toBe('handoff');

      // Pending ops are aborted with paused-for-user; settle them so drainInput & readActiveWindow proceed.
      resolveInFlightInput?.({ ok: true, value: undefined });
      resolveInFlightCapture?.({
        ok: true,
        value: {
          raster: { x: 0, y: 0, width: 1500, height: 1200 },
          mimeType: 'image/png',
          data: new Uint8Array([1, 2, 3]),
        },
      });
      expect(await inFlightInputPromise).toMatchObject({
        ok: false,
        error: { code: 'paused-for-user' },
      });
      expect(await inFlightCapturePromise).toMatchObject({
        ok: false,
        error: { code: 'paused-for-user' },
      });

      const handoff = await handoffPromise;
      expect(handoff.ok).toBe(true);
      if (!handoff.ok) throw new Error('expected handoff');
      expect(drainedCount).toBe(1);

      for (const pausedRes of [
        await service.listMonitors(session),
        await service.captureScreen(session, {
          monitorId: SENTINEL_MONITOR_ID,
        }),
        await service.captureRegion(session, {
          monitorId: SENTINEL_MONITOR_ID,
          region: { x: 0, y: 0, width: 10, height: 10 },
        }),
        await service.movePointer(session, { point: { x: 10, y: 10 } }),
        await service.click(session, { button: 'left', clickCount: 1 }),
        await service.scroll(session, { deltaX: 0, deltaY: 10 }),
        await service.drag(session, {
          button: 'left',
          path: [
            { x: 10, y: 10 },
            { x: 20, y: 20 },
          ],
        }),
        await service.pressKeys(session, { keys: ['Enter'] }),
        await service.typeText(session, { text: 'abc' }),
      ]) {
        expect(pausedRes).toMatchObject({
          ok: false,
          error: { code: 'paused-for-user' },
        });
      }

      expect(
        grantService.resumeFromHandoff(
          handoff.value.handoffId,
          1,
          DESKTOP_SOURCE,
        ),
      ).toEqual({
        ok: true,
        value: 'entered',
      });
      expect(await handoff.value.waitForOutcome()).toBe('entered');

      // Empty capture fails and does NOT clear stale-capture.
      captureMode = 'empty';
      expect(
        await service.captureScreen(session, {
          monitorId: SENTINEL_MONITOR_ID,
        }),
      ).toMatchObject({ ok: false, error: { code: 'backend-failure' } });
      expect(
        await service.click(session, { button: 'left', clickCount: 1 }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });

      // Partial in-bounds raster does NOT clear stale-capture.
      captureMode = 'partial';
      expect(
        await service.captureScreen(session, {
          monitorId: SENTINEL_MONITOR_ID,
        }),
      ).toMatchObject({ ok: true });
      expect(
        await service.movePointer(session, { point: { x: 10, y: 10 } }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });

      // Full capture on monitor 1 clears monitor 1 ONLY; monitor 2 remains stale!
      // click/scroll MUST still refuse stale-capture until movePointer confirms pointer target on monitor 1!
      captureMode = 'full';
      expect(
        await service.captureScreen(session, {
          monitorId: SENTINEL_MONITOR_ID,
        }),
      ).toMatchObject({ ok: true });
      expect(
        await service.click(session, { button: 'left', clickCount: 1 }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });
      expect(
        await service.scroll(session, { deltaX: 0, deltaY: 10 }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });

      expect(
        await service.captureRegion(session, {
          monitorId: SENTINEL_MONITOR_ID,
          region: { x: 0, y: 0, width: 10, height: 10 },
        }),
      ).toMatchObject({ ok: true });
      expect(
        await service.movePointer(session, { point: { x: 10, y: 10 } }),
      ).toEqual({ ok: true, value: undefined });
      expect(
        await service.click(session, { button: 'left', clickCount: 1 }),
      ).toEqual({ ok: true, value: undefined });
      expect(await service.scroll(session, { deltaX: 0, deltaY: 10 })).toEqual({
        ok: true,
        value: undefined,
      });

      // Different monitor (monitor 2 at x=1000) STILL refuses with stale-capture!
      expect(
        await service.captureRegion(session, {
          monitorId: SENTINEL_B64_MONITOR_ID,
          region: { x: 0, y: 0, width: 10, height: 10 },
        }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });
      expect(
        await service.movePointer(session, { point: { x: 1200, y: 10 } }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });
      expect(
        await service.drag(session, {
          button: 'left',
          path: [
            { x: 10, y: 10 },
            { x: 1200, y: 10 },
          ],
        }),
      ).toMatchObject({ ok: false, error: { code: 'stale-capture' } });

      // Capturing monitor 2 allows operations targeting monitor 2.
      expect(
        await service.captureScreen(session, {
          monitorId: SENTINEL_B64_MONITOR_ID,
        }),
      ).toMatchObject({ ok: true });
      expect(
        await service.movePointer(session, { point: { x: 1200, y: 10 } }),
      ).toEqual({ ok: true, value: undefined });

      // Handoff timeout revokes the whole grant: all 9 operations refuse with 'revoked' without Continue.
      const handoff2 = await grantService.beginHandoff(
        session,
        1,
        DESKTOP_SOURCE,
      );
      expect(handoff2.ok).toBe(true);
      if (!handoff2.ok) throw new Error('expected handoff2');
      nowMs += 5_000;
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(await handoff2.value.waitForOutcome()).toBe('refused');

      for (const afterTimeoutRes of [
        await service.listMonitors(session),
        await service.captureScreen(session, {
          monitorId: SENTINEL_MONITOR_ID,
        }),
        await service.captureRegion(session, {
          monitorId: SENTINEL_MONITOR_ID,
          region: { x: 0, y: 0, width: 10, height: 10 },
        }),
        await service.movePointer(session, { point: { x: 10, y: 10 } }),
        await service.click(session, { button: 'left', clickCount: 1 }),
        await service.scroll(session, { deltaX: 0, deltaY: 10 }),
        await service.drag(session, {
          button: 'left',
          path: [
            { x: 10, y: 10 },
            { x: 20, y: 20 },
          ],
        }),
        await service.pressKeys(session, { keys: ['Enter'] }),
        await service.typeText(session, { text: 'abc' }),
      ]) {
        expect(afterTimeoutRes).toMatchObject({
          ok: false,
          error: { code: 'revoked' },
        });
      }
    });

    it('runs an operation after a second consent of the same session', async () => {
      const backend = createFakeBackend();
      const { service, grantService } = createGrantedControlService(
        backend,
        'linux',
        session,
      );
      expect(await service.typeText(session, { text: 'one' })).toMatchObject({
        ok: true,
      });
      await grantService.revoke('user-stop');

      const again = grantService.requestChallenge(
        { session, sessionGeneration: 2, classes: ['input'] },
        DESKTOP_SOURCE,
      );
      if (!again.ok) throw new Error(again.refusal.reason);
      const consent = grantService.answerChallenge(
        {
          challengeId: again.value.challengeId,
          session,
          sessionGeneration: 2,
          classes: ['input'],
          epoch: again.value.epoch,
        },
        DESKTOP_SOURCE,
      );
      if (!consent.ok) throw new Error(consent.refusal.reason);
      expect(await service.typeText(session, { text: 'two' })).toEqual({
        ok: true,
        value: undefined,
      });
    });

    it.each([
      ['is unknown', () => undefined],
      ['is not a number', () => Number.NaN],
      [
        'cannot be read',
        () => {
          throw new Error('lookup boom');
        },
      ],
    ])(
      'refuses an operation when the session generation %s',
      async (_name, getSessionGeneration) => {
        const backend = createFakeBackend();
        const { service } = createGrantedControlService(
          backend,
          'linux',
          session,
          { getSessionGeneration },
        );
        expect(await service.typeText(session, { text: 'x' })).toMatchObject({
          ok: false,
          error: { code: 'revoked' },
        });
        expect(backend.calls.typeText).toBe(0);
      },
    );

    it('r3-6 & r3-8 & r3-10 & r3-11: guards throwing append getter, passes sessionGeneration on every authorize, freezes policy collections, and snapshots monitor bounds once', async () => {
      // 1. Throwing append getter returns fixed backend-failure without raw exception leak.
      const backend = createFakeBackend();
      const throwingAudit = {} as DesktopAuditWriter;
      Object.defineProperty(throwingAudit, 'append', {
        get() {
          throw new Error('ECHO-SECRET-123 audit getter');
        },
      });
      const grantThrow = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      grantSession(grantThrow, session, ['input']);
      const svcThrow = new DesktopControlService(
        backend,
        'linux',
        grantThrow.asGate(),
        {
          getSessionGeneration: (s) => grantThrow.getSessionGeneration(s),
          auditLog: throwingAudit,
        },
      );
      const clickThrowRes = await svcThrow.click(session, {
        button: 'left',
        clickCount: 1,
      });
      expect(clickThrowRes).toMatchObject({
        ok: false,
        error: { code: 'backend-failure' },
      });
      expect(JSON.stringify(clickThrowRes)).not.toContain('ECHO-SECRET-123');

      // 2. DesktopControlService passes sessionGeneration on EVERY authorize call; stale caller generation fails after renewable Stop + gen 2.
      const authSpy = jest.spyOn(grantGateModule, 'authorizeGateOperation');
      const genGrant = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      grantSession(genGrant, session, ['capture', 'input']);
      let liveGen = 1;
      const genSvc = new DesktopControlService(
        backend,
        'linux',
        genGrant.asGate(),
        {
          auditLog: createNoopAuditLog(),
          getSessionGeneration: () => liveGen,
        },
      );
      expect(await genSvc.listMonitors(session)).toMatchObject({ ok: true });
      expect(authSpy).toHaveBeenCalledWith(
        expect.anything(),
        session,
        'capture',
        undefined,
        'listMonitors',
        undefined,
        1,
      );
      authSpy.mockRestore();

      // Renewable Stop -> re-grant at generation 2; stale generation 1 caller is refused.
      await genGrant.revoke('user-stop');
      const ch2 = genGrant.requestChallenge(
        { session, sessionGeneration: 2, classes: ['capture', 'input'] },
        DESKTOP_SOURCE,
      );
      if (!ch2.ok) throw new Error('expected ch2');
      const ans2 = genGrant.answerChallenge(
        {
          challengeId: ch2.value.challengeId,
          session,
          sessionGeneration: 2,
          classes: ['capture', 'input'],
          epoch: ch2.value.epoch,
        },
        DESKTOP_SOURCE,
      );
      if (!ans2.ok) throw new Error('expected ans2');

      expect(await genSvc.listMonitors(session)).toMatchObject({
        ok: false,
        error: { code: 'revoked' },
      });
      liveGen = 2;
      expect(await genSvc.listMonitors(session)).toMatchObject({ ok: true });

      // 3. Exported policy collections are frozen; direct mutation throws and Set.prototype tampering has no effect.
      expect(Object.isFrozen(DESKTOP_OPERATION_CLASSES)).toBe(true);
      expect(Object.isFrozen(DESKTOP_OPERATIONS)).toBe(true);
      expect(Object.isFrozen(DESKTOP_GRANT_REFUSAL_REASONS)).toBe(true);
      expect(Object.isFrozen(DESKTOP_AUDIT_OUTCOMES)).toBe(true);
      expect(() => {
        (DESKTOP_OPERATION_CLASSES as Record<string, string>)['click'] =
          'capture';
      }).toThrow(TypeError);
      expect(() => {
        (DESKTOP_OPERATIONS as string[]).push('fakeOp');
      }).toThrow(TypeError);
      expect(() => {
        (DESKTOP_COORDINATE_OPERATIONS as Set<string>).clear();
      }).toThrow(TypeError);
      expect(() => {
        (DESKTOP_POINTER_OPERATIONS as Set<string>).delete('click');
      }).toThrow(TypeError);
      expect(() => {
        (DESKTOP_WAITING_APPROVAL_KINDS as Set<string>).add('hacked');
      }).toThrow(TypeError);
      expect(() => {
        (DESKTOP_RECOVERY_HINTS as Set<string>).add('hacked');
      }).toThrow(TypeError);
      expect(DESKTOP_OPERATION_CLASSES.click).toBe('input');

      // Even Set.prototype.clear.call cannot weaken stale-capture or approval-kind validation.
      Set.prototype.clear.call(DESKTOP_COORDINATE_OPERATIONS);
      Set.prototype.add.call(DESKTOP_WAITING_APPROVAL_KINDS, 'hacked');
      genGrant.noteWaitingApproval(
        'hacked' as unknown as Parameters<
          DesktopGrantService['noteWaitingApproval']
        >[0],
      );
      expect(genGrant.getState().waitingApprovalName).toBeUndefined();

      // 4. One-time plain copy of backend monitor bounds prevents double-read getter leaks.
      let xReads = 0;
      const getterBounds = {};
      Object.defineProperty(getterBounds, 'x', {
        enumerable: true,
        get() {
          xReads += 1;
          return xReads === 1 ? 0 : 99999;
        },
      });
      Object.assign(getterBounds, { y: 0, width: 1000, height: 800 });
      const getterMonitor = {
        nativeId: 'mon-getter',
        isPrimary: true,
        bounds: getterBounds,
        physicalSize: { width: 1000, height: 800 },
        scaleFactor: 1,
      } as unknown as BackendMonitor;

      const getterBackend = createFakeBackend({
        async listMonitors() {
          return { ok: true, value: [getterMonitor] };
        },
      });
      const { service: getterSvc } = createGrantedControlService(
        getterBackend,
        'linux',
        toSessionHandle('sess-getter-mon'),
      );
      const monRes = await getterSvc.listMonitors(
        toSessionHandle('sess-getter-mon'),
      );
      expect(monRes.ok).toBe(true);
      expect(xReads).toBe(1);
      if (monRes.ok) {
        expect(monRes.value[0].bounds.x).toBe(0);
      }
    });
  });
});
