/**
 * AutopilotStateService specs — autopilot enabled + permission-level state
 * with optimistic RPC updates and agent-plan-mode bridge.
 *
 * Coverage:
 *   - Constructor triggers `config:autopilot-get` RPC and populates signals.
 *   - `toggleAutopilot` optimistically flips `enabled`, persists via RPC, and
 *     rolls back on failure.
 *   - `setPermissionLevel` optimistically mutates + rolls back on failure.
 *   - Concurrent-call guards via `_isPending` return early.
 *   - `setAgentPlanMode` updates `agentPlanMode` signal directly.
 *   - `handleMessage` for `session:plan-mode-changed` delegates to
 *     `setAgentPlanMode`.
 *   - `statusText` computed derives from enabled + permissionLevel + plan mode.
 *   - Invalid permission levels from backend fall back to 'ask'.
 */

import { TestBed } from '@angular/core/testing';
import {
  MESSAGE_TYPES,
  PERMISSION_LEVEL_NAMES,
  SessionId,
  type PermissionLevel,
} from '@ptah-extension/shared';
import { ClaudeRpcService } from './claude-rpc.service';
import { AutopilotStateService } from './autopilot-state.service';
import {
  createMockRpcService,
  makeSignalStoreHarness,
  rpcError,
  rpcSuccess,
  type MockRpcService,
} from '../../testing';

interface AutopilotStoreState {
  enabled: boolean;
  isPending: boolean;
  permissionLevel: PermissionLevel;
  agentPlanMode: boolean;
  statusText: string;
}

describe('AutopilotStateService', () => {
  let rpc: MockRpcService;
  let consoleWarn: jest.SpyInstance;
  let consoleError: jest.SpyInstance;

  function createService(): AutopilotStateService {
    TestBed.configureTestingModule({
      providers: [
        AutopilotStateService,
        { provide: ClaudeRpcService, useValue: rpc },
      ],
    });
    return TestBed.inject(AutopilotStateService);
  }

  beforeEach(() => {
    rpc = createMockRpcService();
    consoleWarn = jest.spyOn(console, 'warn').mockImplementation();
    consoleError = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    consoleWarn.mockRestore();
    consoleError.mockRestore();
    TestBed.resetTestingModule();
  });

  describe('initial load (config:autopilot-get)', () => {
    it('populates enabled + permissionLevel from the backend response', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'auto-edit' }),
      );

      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      expect(rpc.call).toHaveBeenCalledWith('config:autopilot-get', {});
      expect(harness.read()).toMatchObject({
        enabled: true,
        permissionLevel: 'auto-edit',
      });
    });

    it('falls back to permissionLevel="ask" when the backend returns an invalid level', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          enabled: true,
          permissionLevel: 'bogus' as PermissionLevel,
        }),
      );

      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      expect(harness.signal('permissionLevel')).toBe('ask');
    });

    it('keeps defaults (enabled=false, permissionLevel="ask") on RPC failure', async () => {
      rpc.call.mockResolvedValueOnce(rpcError('no config'));

      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      expect(harness.read()).toMatchObject({
        enabled: false,
        permissionLevel: 'ask',
      });
    });
  });

  describe('toggleAutopilot()', () => {
    async function mkIdle(): Promise<{
      service: AutopilotStateService;
      harness: ReturnType<typeof makeSignalStoreHarness<AutopilotStoreState>>;
    }> {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();
      return { service, harness };
    }

    it('optimistically flips enabled and persists via config:autopilot-toggle', async () => {
      const { service, harness } = await mkIdle();

      rpc.call.mockResolvedValueOnce(rpcSuccess({ success: true }));
      const pending = service.toggleAutopilot();

      // Optimistic: visible before RPC resolves.
      expect(harness.signal('enabled')).toBe(true);

      await pending;

      expect(rpc.call).toHaveBeenCalledWith(
        'config:autopilot-toggle',
        expect.objectContaining({
          enabled: true,
          permissionLevel: 'ask',
          sessionId: null,
        }),
      );
      expect(harness.signal('enabled')).toBe(true);
      expect(harness.signal('isPending')).toBe(false);
    });

    it('rolls back enabled when the RPC reports failure', async () => {
      const { service, harness } = await mkIdle();

      rpc.call.mockResolvedValueOnce(rpcError('persist failed'));
      await service.toggleAutopilot();

      expect(harness.signal('enabled')).toBe(false);
      expect(harness.signal('isPending')).toBe(false);
    });

    it('ignores duplicate toggles while isPending=true (concurrent guard)', async () => {
      const { service, harness } = await mkIdle();

      let resolveInflight: ((v: unknown) => void) | undefined;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInflight = resolve;
          }),
      );

      const first = service.toggleAutopilot();
      expect(harness.signal('isPending')).toBe(true);

      // Duplicate call while pending — returns early, no new RPC.
      await service.toggleAutopilot();
      const toggleCalls = rpc.call.mock.calls.filter(
        (c: unknown[]) => c[0] === 'config:autopilot-toggle',
      );
      expect(toggleCalls).toHaveLength(1);

      resolveInflight?.(rpcSuccess({ success: true }));
      await first;
      expect(harness.signal('isPending')).toBe(false);
    });

    it('forwards an explicit sessionId into the RPC params', async () => {
      const { service } = await mkIdle();
      rpc.call.mockResolvedValueOnce(rpcSuccess({ success: true }));

      await service.toggleAutopilot(
        'sess-42' as unknown as Parameters<
          AutopilotStateService['toggleAutopilot']
        >[0],
      );

      expect(rpc.call).toHaveBeenCalledWith(
        'config:autopilot-toggle',
        expect.objectContaining({ sessionId: 'sess-42' }),
      );
    });
  });

  describe('setPermissionLevel()', () => {
    it('optimistically updates permissionLevel and persists', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'ask' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      rpc.call.mockResolvedValueOnce(rpcSuccess({ success: true }));
      const pending = service.setPermissionLevel('yolo');
      expect(harness.signal('permissionLevel')).toBe('yolo');

      await pending;

      expect(rpc.call).toHaveBeenCalledWith(
        'config:autopilot-toggle',
        expect.objectContaining({
          enabled: true,
          permissionLevel: 'yolo',
        }),
      );
    });

    it('rolls back to the previous permission level when persistence fails', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'auto-edit' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      rpc.call.mockResolvedValueOnce(rpcError('conflict'));
      await service.setPermissionLevel('yolo');

      expect(harness.signal('permissionLevel')).toBe('auto-edit');
    });
  });

  describe('agent plan mode & message handling', () => {
    it('setAgentPlanMode updates the agentPlanMode signal directly', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const consoleLog = jest.spyOn(console, 'log').mockImplementation();
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      service.setAgentPlanMode(true);
      expect(harness.signal('agentPlanMode')).toBe(true);
      service.setAgentPlanMode(false);
      expect(harness.signal('agentPlanMode')).toBe(false);
      consoleLog.mockRestore();
    });

    it('handleMessage routes PLAN_MODE_CHANGED payload to setAgentPlanMode', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const consoleLog = jest.spyOn(console, 'log').mockImplementation();
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      service.handleMessage({
        type: MESSAGE_TYPES.PLAN_MODE_CHANGED,
        payload: { active: true },
      });
      expect(harness.signal('agentPlanMode')).toBe(true);

      service.handleMessage({
        type: MESSAGE_TYPES.PLAN_MODE_CHANGED,
        payload: { active: false },
      });
      expect(harness.signal('agentPlanMode')).toBe(false);
      consoleLog.mockRestore();
    });

    it('refreshes only the named chat after its plan is approved', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'plan' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();
      const sessionId = SessionId.create();
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          enabled: true,
          permissionLevel: 'plan',
          sessionPermissionLevel: 'ask',
        }),
      );
      service.handleMessage({
        type: MESSAGE_TYPES.PLAN_MODE_CHANGED,
        payload: { sessionId },
      });
      await harness.flush();
      expect(service.stateFor(sessionId).permissionLevel).toBe('ask');
      expect(service.stateFor(null).permissionLevel).toBe('plan');
      expect(harness.signal('agentPlanMode')).toBe(false);
    });

    it('waits for a pending toggle before it reads the level of a chat', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'plan' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();
      const sessionId = SessionId.create();
      let finish = (): void => undefined;
      rpc.call.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () =>
            resolve(rpcSuccess({ enabled: true, permissionLevel: 'yolo' }));
        }),
      );
      const toggle = service.setPermissionLevel('yolo', sessionId);
      const calls = rpc.call.mock.calls.length;
      service.handleMessage({
        type: MESSAGE_TYPES.PLAN_MODE_CHANGED,
        payload: { sessionId },
      });
      expect(rpc.call).toHaveBeenCalledTimes(calls);
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          enabled: true,
          permissionLevel: 'yolo',
          sessionPermissionLevel: 'yolo',
        }),
      );
      finish();
      await toggle;
      await harness.flush();
      expect(rpc.call).toHaveBeenLastCalledWith('config:autopilot-get', {
        sessionId,
      });
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
    });

    it('handleMessage ignores malformed payloads', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      service.handleMessage({ type: MESSAGE_TYPES.PLAN_MODE_CHANGED });
      expect(harness.signal('agentPlanMode')).toBe(false);
    });

    it('exposes MESSAGE_TYPES.PLAN_MODE_CHANGED via handledMessageTypes', () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const service = createService();
      expect(service.handledMessageTypes).toContain(
        MESSAGE_TYPES.PLAN_MODE_CHANGED,
      );
    });
  });

  describe('statusText computed', () => {
    it('returns "Manual" when disabled', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'yolo' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      expect(harness.signal('statusText')).toBe('Manual');
    });

    it('returns the permission-level display name when enabled', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'auto-edit' }),
      );
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      expect(harness.signal('statusText')).toBe(
        PERMISSION_LEVEL_NAMES['auto-edit'],
      );
    });

    it('returns "Plan Mode" when agent-initiated plan mode is active (overrides enabled/level)', async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: true, permissionLevel: 'yolo' }),
      );
      const consoleLog = jest.spyOn(console, 'log').mockImplementation();
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();

      service.setAgentPlanMode(true);
      expect(harness.signal('statusText')).toBe('Plan Mode');
      consoleLog.mockRestore();
    });
  });

  // TASK_2026_660 — a toggle re-gates only its own tab's session, so each tab
  // shows its session's live level; a tab without a session shows the default.
  describe('per-tab state', () => {
    const TAB_A = SessionId.from('1b4e28ba-2fa1-41d2-883f-0016d3cca427');
    const TAB_B = SessionId.from('6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b');

    async function mkWithLiveB(): Promise<AutopilotStateService> {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const service = createService();
      await makeSignalStoreHarness<AutopilotStoreState>(service).flush();
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          enabled: false,
          permissionLevel: 'ask',
          sessionPermissionLevel: 'auto-edit',
        }),
      );
      await service.refreshSession(TAB_B);
      return service;
    }

    it("reads a tab's live session level from the host", async () => {
      const service = await mkWithLiveB();

      expect(rpc.call).toHaveBeenCalledWith('config:autopilot-get', {
        sessionId: TAB_B,
      });
      expect(service.stateFor(TAB_B)).toEqual({
        enabled: true,
        permissionLevel: 'auto-edit',
      });
      expect(service.statusTextFor(service.stateFor(TAB_B))).toBe(
        PERMISSION_LEVEL_NAMES['auto-edit'],
      );
    });

    it("a toggle in tab A leaves tab B's live level alone", async () => {
      const service = await mkWithLiveB();
      rpc.call.mockResolvedValue(rpcSuccess({ success: true }));

      await service.setPermissionLevel('yolo', TAB_A);
      await service.toggleAutopilot(TAB_A);

      expect(rpc.call).toHaveBeenLastCalledWith('config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: TAB_A,
      });
      expect(service.stateFor(TAB_A)).toEqual({
        enabled: true,
        permissionLevel: 'yolo',
      });
      expect(service.stateFor(TAB_B)).toEqual({
        enabled: true,
        permissionLevel: 'auto-edit',
      });
      // The saved default follows the last toggle: a fresh tab starts there.
      expect(service.stateFor(null)).toEqual({
        enabled: true,
        permissionLevel: 'yolo',
      });
    });

    it('a toggle in a tab with no session sends null and changes no tab', async () => {
      const service = await mkWithLiveB();
      rpc.call.mockResolvedValue(rpcSuccess({ success: true }));

      await service.toggleAutopilot(null);

      expect(rpc.call).toHaveBeenLastCalledWith('config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'ask',
        sessionId: null,
      });
      expect(service.stateFor(TAB_B).permissionLevel).toBe('auto-edit');
    });

    it('disables a live session: the tab shows Manual, the level is kept for next enable', async () => {
      const service = await mkWithLiveB();
      rpc.call.mockResolvedValue(rpcSuccess({ success: true }));

      await service.toggleAutopilot(TAB_B);

      expect(rpc.call).toHaveBeenLastCalledWith('config:autopilot-toggle', {
        enabled: false,
        permissionLevel: 'auto-edit',
        sessionId: TAB_B,
      });
      expect(service.stateFor(TAB_B).enabled).toBe(false);
      expect(service.statusTextFor(service.stateFor(TAB_B))).toBe('Manual');
      expect(service.permissionLevel()).toBe('auto-edit');
    });

    it('shows the saved default for a session that is not live', async () => {
      const service = await mkWithLiveB();
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({
          enabled: false,
          permissionLevel: 'ask',
          sessionPermissionLevel: null,
        }),
      );

      await service.refreshSession(TAB_B);

      expect(service.stateFor(TAB_B)).toEqual({
        enabled: false,
        permissionLevel: 'ask',
      });
    });

    it('rolls the tab back when the toggle fails', async () => {
      const service = await mkWithLiveB();
      rpc.call.mockResolvedValueOnce(rpcError('backend down'));

      await service.toggleAutopilot(TAB_B);

      expect(service.stateFor(TAB_B)).toEqual({
        enabled: true,
        permissionLevel: 'auto-edit',
      });
      expect(service.enabled()).toBe(false);
    });

    it('discards a host read overtaken by a toggle', async () => {
      const service = await mkWithLiveB();
      let resolveRead: (value: unknown) => void = () => undefined;
      rpc.call.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRead = resolve as (value: unknown) => void;
        }),
      );
      const read = service.refreshSession(TAB_B);
      rpc.call.mockResolvedValueOnce(rpcSuccess({ success: true }));
      await service.toggleAutopilot(TAB_B);

      resolveRead(
        rpcSuccess({
          enabled: false,
          permissionLevel: 'ask',
          sessionPermissionLevel: 'auto-edit',
        }),
      );
      await read;

      expect(service.stateFor(TAB_B).enabled).toBe(false);
    });

    it("keeps tab B's first host read when tab A is toggled while it loads", async () => {
      rpc.call.mockResolvedValueOnce(
        rpcSuccess({ enabled: false, permissionLevel: 'ask' }),
      );
      const service = createService();
      await makeSignalStoreHarness<AutopilotStoreState>(service).flush();
      let resolveRead: (value: unknown) => void = () => undefined;
      rpc.call.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRead = resolve as (value: unknown) => void;
        }),
      );
      const read = service.refreshSession(TAB_B);
      rpc.call.mockResolvedValue(rpcSuccess({ success: true }));
      await service.setPermissionLevel('yolo', TAB_A);
      await service.toggleAutopilot(TAB_A);

      resolveRead(
        rpcSuccess({
          enabled: true,
          permissionLevel: 'yolo',
          sessionPermissionLevel: 'auto-edit',
        }),
      );
      await read;

      expect(service.stateFor(TAB_B)).toEqual({
        enabled: true,
        permissionLevel: 'auto-edit',
      });
      expect(service.stateFor(TAB_A)).toEqual({
        enabled: true,
        permissionLevel: 'yolo',
      });
    });
  });

  describe('another client changes the level', () => {
    interface Host {
      enabled: boolean;
      permissionLevel: PermissionLevel;
      sessions: Map<string, PermissionLevel>;
    }
    let host: Host;

    /** Answers a test holds back: the next read of a key waits for one. */
    let held: Map<string, Promise<unknown>[]>;

    /**
     * Hold the next read of the saved default (`'default'`) or of a session.
     * The returned function answers it with a fixed host state.
     */
    function holdNext(
      key: string,
      answers:
        { enabled: boolean; level: PermissionLevel; live?: string } | 'fail',
    ): () => void {
      let release = (): void => undefined;
      const answer = new Promise((resolve) => {
        release = () =>
          resolve(
            answers === 'fail'
              ? rpcError('timeout')
              : rpcSuccess({
                  enabled: answers.enabled,
                  permissionLevel: answers.level,
                  ...(answers.live === undefined
                    ? {}
                    : { sessionPermissionLevel: answers.live }),
                }),
          );
      });
      held.set(key, [...(held.get(key) ?? []), answer]);
      return release;
    }

    /** The params of each `config:autopilot-get` call so far. */
    function reads(): unknown[] {
      return rpc.call.mock.calls
        .filter(([method]) => method === 'config:autopilot-get')
        .map(([, params]) => params);
    }

    /** A host that answers `config:autopilot-get` and `-toggle` from `host`. */
    function serveHost(): void {
      const answer = async (
        method: string,
        params?: { sessionId?: string | null },
      ) => {
        if (method === 'config:autopilot-toggle') return rpcSuccess({});
        const queued = held.get(params?.sessionId ?? 'default')?.shift();
        if (queued) return queued;
        const live = params?.sessionId
          ? (host.sessions.get(params.sessionId) ?? null)
          : undefined;
        return rpcSuccess({
          enabled: host.enabled,
          permissionLevel: host.permissionLevel,
          ...(live === undefined ? {} : { sessionPermissionLevel: live }),
        });
      };
      rpc.call.mockImplementation(answer as never);
    }

    async function ready(
      initial: Partial<Pick<Host, 'enabled'>> = {},
    ): Promise<{
      service: AutopilotStateService;
      settle: () => Promise<void>;
    }> {
      Object.assign(host, initial);
      serveHost();
      const service = createService();
      const harness = makeSignalStoreHarness<AutopilotStoreState>(service);
      await harness.flush();
      return { service, settle: () => harness.flush() };
    }

    beforeEach(() => {
      host = { enabled: false, permissionLevel: 'ask', sessions: new Map() };
      held = new Map();
    });

    it('handles the push and the reconnect message', async () => {
      const { service } = await ready();
      expect(service.handledMessageTypes).toEqual(
        expect.arrayContaining([
          MESSAGE_TYPES.AUTOPILOT_CHANGED,
          MESSAGE_TYPES.REMOTE_RECONNECTED,
        ]),
      );
    });

    it('moves the saved default from Manual to Full Auto and back', async () => {
      const { service, settle } = await ready();
      expect(service.statusText()).toBe('Manual');

      host.enabled = true;
      host.permissionLevel = 'yolo';
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      await settle();
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
      expect(service.enabled()).toBe(true);

      host.enabled = false;
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      await settle();
      expect(service.statusText()).toBe('Manual');
    });

    it('moves the live level of a known session', async () => {
      const { service, settle } = await ready();
      const sessionId = SessionId.create();
      host.sessions.set(sessionId, 'ask');
      await service.refreshSession(sessionId);
      expect(service.stateFor(sessionId).enabled).toBe(false);

      host.sessions.set(sessionId, 'yolo');
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      await settle();
      expect(service.stateFor(sessionId)).toEqual({
        enabled: true,
        permissionLevel: 'yolo',
      });

      host.sessions.set(sessionId, 'ask');
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      await settle();
      expect(service.stateFor(sessionId).enabled).toBe(false);
    });

    it('reads the default and the session that the push names', async () => {
      const { service, settle } = await ready();
      const sessionId = SessionId.create();
      host.sessions.set(sessionId, 'auto-edit');
      const before = reads().length;
      service.handleMessage({
        type: MESSAGE_TYPES.AUTOPILOT_CHANGED,
        payload: { sessionId },
      });
      await settle();
      expect(reads().slice(before)).toEqual(
        expect.arrayContaining([{}, { sessionId }]),
      );
      expect(reads().length - before).toBe(2);
      expect(service.stateFor(sessionId).permissionLevel).toBe('auto-edit');
    });

    it('reads again after a reconnect', async () => {
      const { service, settle } = await ready();
      const sessionId = SessionId.create();
      host.sessions.set(sessionId, 'ask');
      await service.refreshSession(sessionId);

      host.enabled = true;
      host.permissionLevel = 'yolo';
      host.sessions.set(sessionId, 'yolo');
      const before = reads().length;
      service.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
      await settle();
      expect(reads().slice(before)).toEqual(
        expect.arrayContaining([{}, { sessionId }]),
      );
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
    });

    it.each([
      ['not live', false],
      ['failed', true],
    ])(
      'reads a tab again after a reconnect when its first read was %s',
      async (_name, fails) => {
        const { service, settle } = await ready();
        const tabA = SessionId.create();
        const tabB = SessionId.create();
        host.sessions.set(tabB, 'ask');
        if (fails) rpc.call.mockResolvedValueOnce(rpcError('offline'));
        await service.refreshSession(tabA);
        await service.refreshSession(tabB);
        expect(service.stateFor(tabA).enabled).toBe(false);

        // While the page was offline tab A started at Full Auto, then the
        // default went back to Manual.
        host.sessions.set(tabA, 'yolo');
        const before = reads().length;
        service.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
        await settle();
        expect(reads().slice(before)).toEqual(
          expect.arrayContaining([
            {},
            { sessionId: tabA },
            { sessionId: tabB },
          ]),
        );
        expect(service.stateFor(tabA).permissionLevel).toBe('yolo');
        expect(service.stateFor(null).enabled).toBe(false);
      },
    );

    it('keeps the shown level when the read fails', async () => {
      const { service, settle } = await ready();
      host.enabled = true;
      host.permissionLevel = 'yolo';
      rpc.call.mockResolvedValue(rpcError('offline'));
      const before = reads().length;
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      await settle();
      expect(reads().slice(before)).toEqual([{}]);
      expect(service.statusText()).toBe('Manual');
    });

    it('does not let a late read undo a newer toggle', async () => {
      const { service, settle } = await ready({ enabled: true });
      const finishRead = holdNext('default', {
        enabled: false,
        level: 'ask',
      });
      const before = reads().length;
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      expect(reads().slice(before)).toEqual([{}]);

      host.enabled = true;
      host.permissionLevel = 'yolo';
      await service.setPermissionLevel('yolo');
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);

      finishRead();
      await settle();
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
    });

    it('does not let an older answer undo a newer one for the default', async () => {
      const { service, settle } = await ready();
      const olderAnswer = holdNext('default', { enabled: false, level: 'ask' });
      const newerAnswer = holdNext('default', { enabled: true, level: 'yolo' });
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });

      newerAnswer();
      await settle();
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
      olderAnswer();
      await settle();
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
    });

    it('does not let an older answer undo a newer one for a session', async () => {
      const { service, settle } = await ready();
      const sessionId = SessionId.create();
      const olderAnswer = holdNext(sessionId, {
        enabled: false,
        level: 'ask',
        live: 'ask',
      });
      const newerAnswer = holdNext(sessionId, {
        enabled: false,
        level: 'ask',
        live: 'yolo',
      });
      const first = service.refreshSession(sessionId);
      const second = service.refreshSession(sessionId);

      newerAnswer();
      await second;
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
      olderAnswer();
      await first;
      await settle();
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
    });

    it.each([['newer'], ['older']])(
      'applies the older answer for the default when the newer read fails, %s first',
      async (first) => {
        const { service, settle } = await ready();
        const older = holdNext('default', { enabled: true, level: 'yolo' });
        const newer = holdNext('default', 'fail');
        service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
        service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });

        for (const finish of first === 'newer'
          ? [newer, older]
          : [older, newer]) {
          finish();
          await settle();
        }
        expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
      },
    );

    it.each([['newer'], ['older']])(
      'applies the older answer for a session when the newer read fails, %s first',
      async (first) => {
        const { service, settle } = await ready();
        const sessionId = SessionId.create();
        const older = holdNext(sessionId, {
          enabled: false,
          level: 'ask',
          live: 'yolo',
        });
        const newer = holdNext(sessionId, 'fail');
        const reads1 = service.refreshSession(sessionId);
        const reads2 = service.refreshSession(sessionId);

        for (const finish of first === 'newer'
          ? [newer, older]
          : [older, newer]) {
          finish();
          await settle();
        }
        await Promise.all([reads1, reads2]);
        expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
      },
    );

    it('reads the host again after a failed toggle displaced a read of the default', async () => {
      const { service, settle } = await ready();
      const lateRead = holdNext('default', { enabled: false, level: 'ask' });
      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });

      // Another client moved the host to Full Auto; the toggle of this page
      // is refused and the host sends no push for it.
      host.enabled = true;
      host.permissionLevel = 'yolo';
      rpc.call.mockResolvedValueOnce(rpcError('refused'));
      const before = reads().length;
      await service.toggleAutopilot();
      await settle();
      expect(reads().slice(before)).toEqual([{}]);
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);

      lateRead();
      await settle();
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES.yolo);
    });

    it('reads the host again after a failed toggle displaced a read of its session', async () => {
      const { service, settle } = await ready();
      const sessionId = SessionId.create();
      host.sessions.set(sessionId, 'ask');
      await service.refreshSession(sessionId);
      const lateRead = holdNext(sessionId, {
        enabled: false,
        level: 'ask',
        live: 'ask',
      });
      service.handleMessage({
        type: MESSAGE_TYPES.AUTOPILOT_CHANGED,
        payload: { sessionId },
      });

      host.sessions.set(sessionId, 'yolo');
      rpc.call.mockResolvedValueOnce(rpcError('refused'));
      const before = reads().length;
      await service.toggleAutopilot(sessionId);
      await settle();
      expect(reads().slice(before)).toEqual(
        expect.arrayContaining([{ sessionId }, {}]),
      );
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');

      lateRead();
      await settle();
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
    });

    it('holds a read of the default back until the toggle ends', async () => {
      const { service, settle } = await ready();
      let finishToggle = (): void => undefined;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishToggle = () => resolve(rpcSuccess({}));
          }),
      );
      const toggle = service.setPermissionLevel('yolo');
      // No caller reads the default while a toggle is pending today (a push
      // waits); this keeps the rule for a caller that does.
      const before = reads().length;
      await (
        service as unknown as { refreshDefault(): Promise<void> }
      ).refreshDefault();
      expect(reads().length).toBe(before);
      expect(service.permissionLevel()).toBe('yolo');

      host.permissionLevel = 'yolo';
      finishToggle();
      await toggle;
      await settle();
      expect(reads().slice(before)).toEqual([{}]);
      expect(service.permissionLevel()).toBe('yolo');
    });

    it('holds a read of the toggled session back until the toggle ends', async () => {
      const { service, settle } = await ready({ enabled: true });
      const sessionId = SessionId.create();
      const otherSession = SessionId.create();
      host.sessions.set(sessionId, 'ask');
      host.sessions.set(otherSession, 'auto-edit');
      let finishToggle = (): void => undefined;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishToggle = () => resolve(rpcSuccess({}));
          }),
      );
      const toggle = service.setPermissionLevel('yolo', sessionId);
      const before = reads().length;

      // The host still answers with the level from before the toggle.
      await service.refreshSession(sessionId);
      expect(reads().length).toBe(before);
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
      // Another session is not held back.
      await service.refreshSession(otherSession);
      expect(reads().slice(before)).toEqual([{ sessionId: otherSession }]);

      host.sessions.set(sessionId, 'yolo');
      finishToggle();
      await toggle;
      await settle();
      expect(reads().slice(before)).toEqual([
        { sessionId: otherSession },
        { sessionId },
      ]);
      expect(service.stateFor(sessionId).permissionLevel).toBe('yolo');
    });

    it('waits for an own toggle, then reads the host once', async () => {
      const { service, settle } = await ready({ enabled: true });
      let finishToggle = (): void => undefined;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishToggle = () => resolve(rpcSuccess({}));
          }),
      );
      host.enabled = true;
      host.permissionLevel = 'auto-edit';
      const toggle = service.setPermissionLevel('auto-edit');
      const calls = rpc.call.mock.calls.length;

      service.handleMessage({ type: MESSAGE_TYPES.AUTOPILOT_CHANGED });
      expect(rpc.call).toHaveBeenCalledTimes(calls);
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES['auto-edit']);

      finishToggle();
      await toggle;
      await settle();
      expect(rpc.call).toHaveBeenLastCalledWith('config:autopilot-get', {});
      expect(service.statusText()).toBe(PERMISSION_LEVEL_NAMES['auto-edit']);
    });
  });
});
