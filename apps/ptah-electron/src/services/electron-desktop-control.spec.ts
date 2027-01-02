import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  BackendCapability,
  BackendResult,
  DesktopBackend,
  DesktopControlPort,
  DesktopOperation,
  DesktopGrantStatus,
  DesktopPlatform,
  Result,
} from '@ptah-extension/desktop-control-contracts';
import {
  DESKTOP_OPERATIONS,
  CapabilityFirstDesktopPort,
  DesktopGrantService,
  NullDesktopBackend,
  formatUnsupportedReason,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import {
  approvalRefusalReason,
  createElectronDesktopControl as createControl,
  notifyApprovalGuardOnGrantEnd,
  refusesApprovals,
  type ElectronDesktopControl,
} from './electron-desktop-control';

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
    readActiveWindow: () => base.readActiveWindow(),
    closeSession: (session) => base.closeSession(session),
    drainInput: (session) => base.drainInput(session),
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

/** Builds the adapter with fakes for the guard and the audit writer. */
function createControlWithFakes(
  options: {
    platform?: string;
    backend?: DesktopBackend;
    logger?: { warn: jest.Mock };
  } = {},
): ElectronDesktopControl & {
  readonly grantActive: () => boolean;
  readonly refusalReason: () => string | undefined;
  /** Records each `notifyGrantEnded` call of the fake approval guard. */
  readonly notifyGrantEnded: jest.Mock;
} {
  const notifyGrantEnded = jest.fn();
  let isActive: () => boolean = () => false;
  let reason: (() => string) | undefined;
  const control = createControl({
    platform: options.platform,
    backend: options.backend,
    logger: { warn: options.logger?.warn ?? jest.fn() },
    approvalGuard: {
      isReady: () => true,
      bindGrantActivity: (probe, refusalReason) => {
        isActive = probe;
        reason = refusalReason;
        return () => undefined;
      },
      onRefused: () => () => undefined,
      notifyGrantEnded,
    },
    auditLog: { append: async () => undefined },
  });
  return {
    ...control,
    grantActive: () => isActive(),
    refusalReason: () => reason?.(),
    notifyGrantEnded,
  };
}

/** The port of the adapter. No consent card is answered: none can open. */
function createElectronDesktopControl(
  options: {
    platform?: string;
    backend?: DesktopBackend;
    logger?: { warn: jest.Mock };
  } = {},
): DesktopControlPort {
  return createControlWithFakes(options).port;
}

describe('ElectronDesktopControl', () => {
  it('checks the capability first and imports nothing from electron', () => {
    const port = createElectronDesktopControl({ platform: 'linux' });
    expect(port).toBeInstanceOf(CapabilityFirstDesktopPort);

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

  it('refuses a supported operation without a grant, opens no challenge and never reaches the backend', async () => {
    const warn = jest.fn();
    const click = jest.fn(async (): Promise<BackendResult<void>> => ({
      ok: true,
      value: undefined,
    }));
    const typeText = jest.fn(async (): Promise<BackendResult<void>> => ({
      ok: true,
      value: undefined,
    }));
    const backend = createNullBackendWithOverrides({
      getCapabilities: async () => {
        const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
        for (const op of DESKTOP_OPERATIONS) {
          caps[op] = true;
        }
        return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
      },
      click,
      typeText,
    });
    const control = createControlWithFakes({
      platform: 'linux',
      logger: { warn },
      backend,
    });
    const session = toSessionHandle('session-without-grant');

    for (const result of [
      await control.port.click(session, { button: 'left', clickCount: 1 }),
      await control.port.typeText(session, { text: 'hello' }),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('consent-required');
      }
    }
    expect(click).not.toHaveBeenCalled();
    expect(typeText).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(control.getState()).toMatchObject({ status: 'idle', classes: [] });
    expect(control.getState().challengeId).toBeUndefined();
    expect(control.grantActive()).toBe(false);
  });
});

describe('createElectronDesktopControl session generation', () => {
  afterEach(() => jest.restoreAllMocks());

  it('runs an operation after a second consent of the same session', async () => {
    // The adapter does not expose its grant, so take it from the gate it builds.
    const asGate = jest.spyOn(DesktopGrantService.prototype, 'asGate');
    const typeText = jest.fn(async (): Promise<BackendResult<void>> => ({
      ok: true,
      value: undefined,
    }));
    const { port } = createControlWithFakes({
      platform: 'linux',
      backend: createNullBackendWithOverrides({
        getCapabilities: async () => {
          const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
          for (const op of DESKTOP_OPERATIONS) caps[op] = true;
          return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
        },
        closeSession: async () => ({ ok: true, value: undefined }),
        typeText,
      }),
    });
    const grant = asGate.mock.contexts[0] as DesktopGrantService;
    const session = toSessionHandle('session-consented-twice');
    const source = { kind: 'desktop' } as const;
    const classes = ['input'] as const;

    for (const sessionGeneration of [1, 2]) {
      const challenge = grant.requestChallenge(
        { session, sessionGeneration, classes },
        source,
      );
      if (!challenge.ok) throw new Error(challenge.refusal.reason);
      const { challengeId, epoch } = challenge.value;
      const consent = grant.answerChallenge(
        { challengeId, epoch, session, sessionGeneration, classes },
        source,
      );
      if (!consent.ok) throw new Error(consent.refusal.reason);
      expect(await port.typeText(session, { text: 'hello' })).toMatchObject({
        ok: true,
      });
      await grant.revoke('user-stop');
    }
    expect(typeText).toHaveBeenCalledTimes(2);
  });
});

describe('createElectronDesktopControl grant end', () => {
  afterEach(() => jest.restoreAllMocks());

  it('tells the approval guard when a grant created by the adapter ends', () => {
    let listener: ((state: { status: DesktopGrantStatus }) => void) | undefined;
    jest
      .spyOn(DesktopGrantService.prototype, 'onStateChange')
      .mockImplementation((next) => {
        listener = next as typeof listener;
        return () => undefined;
      });
    const control = createControlWithFakes({ platform: 'linux' });
    // The adapter subscribes to the grant it created.
    expect(listener).toBeDefined();
    listener?.({ status: 'challenge' });
    listener?.({ status: 'granted' });
    expect(control.notifyGrantEnded).not.toHaveBeenCalled();
    listener?.({ status: 'idle' });
    expect(control.notifyGrantEnded).toHaveBeenCalledTimes(1);
  });
});

describe('refusesApprovals', () => {
  it.each([
    ['challenge', true],
    ['granted', true],
    ['handoff', true],
    ['revoking', true],
    ['idle', false],
  ] as const)(
    'refuses approvals in %s: %s (a consent request counts as activity)',
    (status, refused) => {
      expect(refusesApprovals(status)).toBe(refused);
    },
  );
});

describe('approvalRefusalReason', () => {
  it('asks for a restart when desktop control did not stop cleanly', () => {
    expect(approvalRefusalReason({ recoveryHint: 'restart-required' })).toBe(
      'restart-required',
    );
    expect(approvalRefusalReason({})).toBe('grant-active');
  });

  it('binds the reason with the grant activity', () => {
    expect(createControlWithFakes().refusalReason()).toBe('grant-active');
  });
});

describe('notifyApprovalGuardOnGrantEnd', () => {
  function setup() {
    let listener: ((state: { status: DesktopGrantStatus }) => void) | undefined;
    const notifyGrantEnded = jest.fn();
    const unsubscribe = jest.fn();
    notifyApprovalGuardOnGrantEnd(
      {
        onStateChange: (next) => {
          listener = next as typeof listener;
          return unsubscribe;
        },
      },
      { notifyGrantEnded },
    );
    return {
      emit: (status: DesktopGrantStatus) => listener?.({ status }),
      notifyGrantEnded,
    };
  }

  it('notifies once when a refusing state changes to idle', () => {
    const { emit, notifyGrantEnded } = setup();
    emit('challenge');
    emit('granted');
    expect(notifyGrantEnded).not.toHaveBeenCalled();
    emit('idle');
    expect(notifyGrantEnded).toHaveBeenCalledTimes(1);
    emit('idle');
    expect(notifyGrantEnded).toHaveBeenCalledTimes(1);
  });

  it('does not notify for a state that never refused', () => {
    const { emit, notifyGrantEnded } = setup();
    emit('idle');
    expect(notifyGrantEnded).not.toHaveBeenCalled();
  });
});
