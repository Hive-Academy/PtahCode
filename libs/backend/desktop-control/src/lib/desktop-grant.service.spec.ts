import type {
  BackendCapability,
  BackendResult,
  DesktopActiveWindow,
  DesktopApprovalGuardProbe,
  DesktopAuditEntry,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopChallenge,
  DesktopGrantGate,
  DesktopGrantSource,
  DesktopGrantState,
  DesktopOperation,
  DesktopWaitingApprovalKind,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { DesktopControlService } from './desktop-control.service';
import { DesktopGrantSessionStore } from './desktop-grant-session-store';
import {
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  DesktopGrantService,
  type DesktopGrantTimers,
} from './desktop-grant.service';
import { getRefusalMessage } from './messages';
import { DESKTOP_HANDOFF_HINT_ID, DESKTOP_OPERATIONS } from './operations';
import { toSessionHandle } from './session-handle';

const DESKTOP_SOURCE: DesktopGrantSource = { kind: 'desktop' };
const REMOTE_SOURCE: DesktopGrantSource = { kind: 'remote' };
const INTERNAL_SOURCE: DesktopGrantSource = { kind: 'internal' };
const READY_PROBE: DesktopApprovalGuardProbe = { isReady: () => true };

function createNoopAuditLog(): DesktopAuditWriter {
  return { append: async () => undefined };
}

function mustOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | {
        readonly ok: false;
        readonly refusal: { readonly reason: string; readonly message: string };
      },
  context: string,
): T {
  if (!result.ok) {
    throw new Error(
      `${context} unexpectedly refused: ${result.refusal.reason} (${result.refusal.message})`,
    );
  }
  return result.value;
}

async function flushMicrotasks(rounds = 15): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function createFakeGrantBackend(
  overrides: Partial<DesktopBackend> = {},
): DesktopBackend & {
  closedSessions: SessionHandle[];
  drainedSessions: SessionHandle[];
  readActiveWindowCalls: number;
} {
  const closedSessions: SessionHandle[] = [];
  const drainedSessions: SessionHandle[] = [];

  const backend: DesktopBackend & {
    closedSessions: SessionHandle[];
    drainedSessions: SessionHandle[];
    readActiveWindowCalls: number;
  } = {
    closedSessions,
    drainedSessions,
    readActiveWindowCalls: 0,
    async getCapabilities(): Promise<
      Readonly<Record<DesktopOperation, BackendCapability>>
    > {
      const caps: Partial<Record<DesktopOperation, BackendCapability>> = {};
      for (const op of DESKTOP_OPERATIONS) {
        caps[op] = true;
      }
      return caps as Readonly<Record<DesktopOperation, BackendCapability>>;
    },
    async listMonitors() {
      return { ok: true, value: [] };
    },
    async captureScreen() {
      return { ok: false, code: 'unsupported' };
    },
    async captureRegion() {
      return { ok: false, code: 'unsupported' };
    },
    async movePointer() {
      return { ok: true, value: undefined };
    },
    async click() {
      return { ok: true, value: undefined };
    },
    async scroll() {
      return { ok: true, value: undefined };
    },
    async drag() {
      return { ok: true, value: undefined };
    },
    async pressKeys() {
      return { ok: true, value: undefined };
    },
    async typeText() {
      return { ok: true, value: undefined };
    },
    async readActiveWindow(
      signal?: AbortSignal,
    ): Promise<BackendResult<DesktopActiveWindow>> {
      if (signal?.aborted) {
        return { ok: false, code: 'consent-required' };
      }
      backend.readActiveWindowCalls += 1;
      return {
        ok: true,
        value: { title: 'Sign in - Portal', application: 'Browser' },
      };
    },
    async closeSession(session: SessionHandle): Promise<BackendResult<void>> {
      closedSessions.push(session);
      return { ok: true, value: undefined };
    },
    async drainInput(
      session: SessionHandle,
      signal?: AbortSignal,
    ): Promise<BackendResult<void>> {
      if (signal?.aborted) {
        return { ok: false, code: 'consent-required' };
      }
      drainedSessions.push(session);
      return { ok: true, value: undefined };
    },
    ...overrides,
  };
  return backend;
}

function grantViaChallenge(
  service: DesktopGrantService,
  session: SessionHandle,
  sessionGeneration: number,
  classes: readonly ('capture' | 'input')[] = ['capture', 'input'],
  agentName = 'Primary Agent',
): DesktopChallenge {
  const challenge = mustOk(
    service.requestChallenge(
      { session, sessionGeneration, classes, agentName },
      DESKTOP_SOURCE,
    ),
    'requestChallenge',
  );
  mustOk(
    service.answerChallenge(
      {
        challengeId: challenge.challengeId,
        session,
        sessionGeneration,
        classes,
        epoch: challenge.epoch,
      },
      DESKTOP_SOURCE,
    ),
    'answerChallenge',
  );
  return challenge;
}

describe('DesktopGrantService', () => {
  const sessionA = toSessionHandle('raw-session-alpha');
  const sessionA2 = toSessionHandle('raw-session-alpha-gen2');
  const sessionA3 = toSessionHandle('raw-session-alpha-gen3');
  const sessionB = toSessionHandle('raw-session-beta');

  afterEach(() => {
    jest.useRealTimers();
  });

  it('grants consent via one-use challenge, takes exclusive lease on first operation, and uses opaque non-restarting labels', async () => {
    const nowMs = 1_000_000;
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
      idleTimeoutMs: 60_000,
    });
    const gate = service.asGate();
    const states: DesktopGrantState[] = [];
    service.onStateChange((state) => states.push(state));

    expect(service.getState()).toEqual({
      status: 'idle',
      epoch: 0,
      captureEpoch: 0,
      classes: [],
    });

    const req = mustOk(
      service.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: 2,
          classes: ['capture', 'input'],
          agentName: 'Primary Agent',
        },
        DESKTOP_SOURCE,
      ),
      'requestChallenge',
    );
    expect(req.expiresAt).toBe(1_000_000 + DEFAULT_CHALLENGE_TTL_MS);
    expect(req.sessionLabel).toMatch(/^sess-[0-9a-f]{8,16}$/);
    expect(req.agentId).toMatch(/^agent-[0-9a-f]{8,16}$/);
    expect(JSON.stringify(req)).not.toContain('raw-session-alpha');
    expect(service.getState().status).toBe('challenge');

    const ans = mustOk(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 2,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
      'answerChallenge',
    );
    expect(ans.classes).toEqual(['capture']);
    expect(ans.agentId).toBe(req.agentId);
    expect(JSON.stringify(ans)).not.toContain('raw-session-alpha');
    expect(service.getState().status).toBe('granted');
    expect(service.getState().holder).toBeUndefined();

    // First authorized operation acquires the exclusive lease with host-issued labels.
    const capDecision = await gate.authorize(sessionA, 'capture');
    expect(capDecision.ok).toBe(true);
    if (capDecision.ok) {
      expect(capDecision.holderLabel).toMatch(/^holder-[0-9a-f]{8,16}$/);
      expect(service.getState().holder).toEqual({
        label: capDecision.holderLabel,
        agentName: req.agentId,
      });
      capDecision.release();
    }

    // Input is never implied by capture; denial carries effective agentId.
    const inputDecision = await gate.authorize(sessionA, 'input');
    expect(inputDecision).toMatchObject({
      ok: false,
      reason: 'input-not-consented',
      message: getRefusalMessage('input-not-consented'),
      sessionLabel: req.sessionLabel,
      agentId: req.agentId,
    });

    // Restarting a second service instance does NOT reuse 'session-1' predictable label.
    const service2 = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const req2 = mustOk(
      service2.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
      'restart requestChallenge',
    );
    expect(req2.sessionLabel).not.toBe(req.sessionLabel);
    expect(req2.sessionLabel).not.toBe('session-1');

    for (const state of states) {
      expect(JSON.stringify(state)).not.toContain('raw-session-alpha');
    }
  });

  it('requires approvalGuardProbe, trusted desktop source, and randomUUID (fails closed)', async () => {
    const backend = createFakeGrantBackend();
    // Missing probe via cast -> refuses with guard-missing, never allows consent or dispatch.
    const missingProbeService = new (
      DesktopGrantService as unknown as new (
        deps: Record<string, unknown>,
      ) => DesktopGrantService
    )({ backend });
    expect(
      missingProbeService.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'guard-missing' } });
    expect(
      await missingProbeService.asGate().authorize(sessionA, 'capture'),
    ).toMatchObject({ ok: false, reason: 'guard-missing' });

    // Throwing or non-true probe -> refuses with guard-missing.
    let probeMode: 'throw' | 'truthy-number' | 'false' | 'true' = 'throw';
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: {
        isReady: () => {
          if (probeMode === 'throw') throw new Error('probe boom');
          if (probeMode === 'truthy-number') return 1 as unknown as boolean;
          return probeMode === 'true';
        },
      },
      auditLog: createNoopAuditLog(),
    });
    for (const mode of ['throw', 'truthy-number', 'false'] as const) {
      probeMode = mode;
      expect(
        service.requestChallenge(
          { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
          DESKTOP_SOURCE,
        ),
      ).toMatchObject({ ok: false, refusal: { reason: 'guard-missing' } });
    }

    // Grant while ready, then flip probe false -> answer, authorize, handoff all refuse guard-missing.
    probeMode = 'true';
    const ch = mustOk(
      service.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
        },
        DESKTOP_SOURCE,
      ),
      'ready challenge',
    );
    probeMode = 'throw';
    expect(
      service.answerChallenge(
        {
          challengeId: ch.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
          epoch: ch.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'guard-missing' } });

    probeMode = 'true';
    mustOk(
      service.answerChallenge(
        {
          challengeId: ch.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
          epoch: ch.epoch,
        },
        DESKTOP_SOURCE,
      ),
      'answer ready',
    );
    const auth = await service.asGate().authorize(sessionA, 'input');
    expect(auth.ok).toBe(true);
    if (auth.ok) auth.release();

    probeMode = 'false';
    expect(await service.asGate().authorize(sessionA, 'input')).toMatchObject({
      ok: false,
      reason: 'guard-missing',
    });
    expect(
      await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
    ).toMatchObject({ ok: false, refusal: { reason: 'guard-missing' } });

    // Omitted or non-desktop source refused on challenge, answer, beginHandoff, resume, cancel.
    probeMode = 'true';
    const omitted = undefined as unknown as DesktopGrantSource;
    for (const badSource of [omitted, REMOTE_SOURCE, INTERNAL_SOURCE]) {
      expect(
        service.requestChallenge(
          { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
          badSource,
        ),
      ).toMatchObject({ ok: false, refusal: { reason: 'not-user' } });
      expect(
        service.answerChallenge(
          {
            challengeId: ch.challengeId,
            session: sessionA,
            sessionGeneration: 1,
            classes: ['capture'],
            epoch: ch.epoch,
          },
          badSource,
        ),
      ).toMatchObject({ ok: false, refusal: { reason: 'not-user' } });
      expect(await service.beginHandoff(sessionA, 1, badSource)).toMatchObject({
        ok: false,
        refusal: { reason: 'not-user' },
      });
      expect(service.getLocalHandoffTarget(badSource)).toMatchObject({
        ok: false,
        refusal: { reason: 'not-user' },
      });
      expect(service.resumeFromHandoff('ho-1', 1, badSource)).toMatchObject({
        ok: false,
        refusal: { reason: 'not-user' },
      });
      expect(service.cancelHandoff('ho-1', 1, badSource)).toMatchObject({
        ok: false,
        refusal: { reason: 'not-user' },
      });
    }

    // Stop/revoke remains independent of guard probe and source.
    probeMode = 'throw';
    await service.revoke('user-stop');
    expect(service.getState().status).toBe('idle');

    // Without randomUUID, requestChallenge fails closed instead of counter fallback.
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    try {
      const noRandomService = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      expect(
        noRandomService.requestChallenge(
          { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
          DESKTOP_SOURCE,
        ),
      ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: originalCrypto,
      });
    }
  });

  it('expires challenges after 5 minutes via fake timer and rejects late answers', () => {
    jest.useFakeTimers();
    let nowMs = 5_000;
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
    });

    const req = mustOk(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
      'challenge',
    );

    nowMs += DEFAULT_CHALLENGE_TTL_MS;
    jest.advanceTimersByTime(DEFAULT_CHALLENGE_TTL_MS);

    expect(service.getState().status).toBe('idle');
    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toEqual({
      ok: false,
      refusal: {
        reason: 'expired',
        message: getRefusalMessage('expired'),
      },
    });
  });

  it('rejects duplicate challenge answers, wrong session, wrong generation, stale epoch, handle reuse across generations, and unrequested classes', () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });

    const req = mustOk(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 3, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
      'challenge',
    );

    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionB,
          sessionGeneration: 3,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 4,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 3,
          classes: ['capture'],
          epoch: req.epoch + 1,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 3,
          classes: ['capture', 'input'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    mustOk(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 3,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
      'valid answer',
    );

    expect(
      service.answerChallenge(
        {
          challengeId: req.challengeId,
          session: sessionA,
          sessionGeneration: 3,
          classes: ['capture'],
          epoch: req.epoch,
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
  });

  it('refuses concurrent challenge requests with grant-active and second session operations with lease-held', async () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const gate = service.asGate();

    const req1 = mustOk(
      service.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
        },
        DESKTOP_SOURCE,
      ),
      'req1',
    );

    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'grant-active' } });

    mustOk(
      service.answerChallenge(
        {
          challengeId: req1.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
          epoch: req1.epoch,
        },
        DESKTOP_SOURCE,
      ),
      'ans1',
    );

    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'grant-active' } });

    const preLeaseSecond = await gate.authorize(sessionB, 'capture');
    expect(preLeaseSecond.ok).toBe(false);
    if (!preLeaseSecond.ok) {
      expect(preLeaseSecond.reason).toBe('lease-held');
      expect(preLeaseSecond.holderLabel).toMatch(/^holder-[a-zA-Z0-9]+$/);
      expect(JSON.stringify(preLeaseSecond)).not.toContain('raw-session-alpha');
    }

    const firstLease = await gate.authorize(sessionA, 'capture');
    expect(firstLease.ok).toBe(true);
    if (!firstLease.ok) throw new Error('expected firstLease');

    const secondDuringLease = await gate.authorize(sessionB, 'capture');
    expect(secondDuringLease).toMatchObject({
      ok: false,
      reason: 'lease-held',
      message: getRefusalMessage('lease-held'),
      holderLabel: firstLease.holderLabel,
    });
    firstLease.release();
  });

  it('resets idle expiry on each operation, routes idle expiry through revoking barrier, and preserves expired reason', async () => {
    jest.useFakeTimers();
    let nowMs = 10_000;
    let resolveClose: (() => void) | undefined;
    const closedSessions: SessionHandle[] = [];
    const backend = createFakeGrantBackend({
      async closeSession(s) {
        closedSessions.push(s);
        return new Promise<BackendResult<void>>((resolve) => {
          resolveClose = () => resolve({ ok: true, value: undefined });
        });
      },
    });
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    });
    const gate = service.asGate();

    grantViaChallenge(service, sessionA, 1, ['capture']);

    nowMs += 240_000;
    jest.advanceTimersByTime(240_000);
    const op = await gate.authorize(sessionA, 'capture');
    expect(op.ok).toBe(true);
    if (op.ok) op.release();
    expect(service.getState().idleExpiresAt).toBe(
      nowMs + DEFAULT_IDLE_TIMEOUT_MS,
    );

    nowMs += 240_000;
    jest.advanceTimersByTime(240_000);
    expect(service.getState().status).toBe('granted');

    // Expiry triggers revoking barrier: idle is NOT published while closeSession is pending.
    nowMs += 60_000;
    jest.advanceTimersByTime(60_000);
    expect(service.getState().status).toBe('revoking');
    await flushMicrotasks();
    expect(closedSessions).toEqual([sessionA]);
    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ).ok,
    ).toBe(false);

    resolveClose?.();
    await flushMicrotasks();

    expect(service.getState().status).toBe('idle');
    const afterExpiry = await gate.authorize(sessionA, 'capture');
    expect(afterExpiry).toMatchObject({
      ok: false,
      reason: 'expired',
      message: getRefusalMessage('expired'),
    });

    // Sync throw in closeSession during idle expiry must be caught and keep state revoking.
    const throwingService = new DesktopGrantService({
      backend: createFakeGrantBackend({
        closeSession() {
          throw new Error('sync close boom');
        },
      }),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
      idleTimeoutMs: 1_000,
    });
    grantViaChallenge(throwingService, sessionA, 1, ['capture']);
    nowMs += 1_000;
    jest.advanceTimersByTime(1_000);
    await flushMicrotasks();
    expect(throwingService.getState().status).toBe('revoking');
    expect(
      throwingService.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });
  });

  it('uses one shared revocation barrier: duplicate Stops join it, keep revoking until confirmed close, and count retries', async () => {
    let closeAttempts = 0;
    let closeBehavior: 'pending' | 'fail' | 'succeed' = 'pending';
    let resolvePendingClose: ((res: BackendResult<void>) => void) | undefined;
    const states: DesktopGrantStatusSnapshot[] = [];
    type DesktopGrantStatusSnapshot = DesktopGrantState['status'];

    const backend = createFakeGrantBackend({
      async closeSession() {
        closeAttempts += 1;
        if (closeBehavior === 'pending') {
          return new Promise<BackendResult<void>>((resolve) => {
            resolvePendingClose = resolve;
          });
        }
        if (closeBehavior === 'fail') {
          return { ok: false, code: 'backend-failure' };
        }
        return { ok: true, value: undefined };
      },
    });
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    service.onStateChange((s) => states.push(s.status));

    grantViaChallenge(service, sessionA, 1, ['capture']);

    const stop1 = service.revoke('user-stop');
    const stop2 = service.revoke('user-takeover');
    expect(stop2).toBe(stop1);
    expect(service.getState().status).toBe('revoking');
    await flushMicrotasks();
    expect(closeAttempts).toBe(1);

    // Session B cannot obtain consent while close is pending.
    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ).ok,
    ).toBe(false);

    // Close fails -> stays revoking, B still blocked.
    resolvePendingClose?.({ ok: false, code: 'backend-failure' });
    await Promise.all([stop1, stop2]);
    expect(service.getState().status).toBe('revoking');
    expect(states).not.toContain('idle');
    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });

    // Second Stop retries closeSession (attempt #2), still fails -> stays revoking.
    closeBehavior = 'fail';
    await service.revoke('user-stop');
    expect(closeAttempts).toBe(2);
    expect(service.getState().status).toBe('revoking');

    // Third Stop retries closeSession (attempt #3), succeeds -> transitions to idle, B unlocked.
    closeBehavior = 'succeed';
    await service.revoke('user-stop');
    expect(closeAttempts).toBe(3);
    expect(service.getState().status).toBe('idle');
    expect(
      service.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ).ok,
    ).toBe(true);
  });

  it('tracks pending operations until settlement, records effect timeline, and stays revoking on settle timeout', async () => {
    const timeline: string[] = [];
    let resolveDeferredOp: (() => void) | undefined;
    let resolveClose: (() => void) | undefined;

    const backend = createFakeGrantBackend({
      async closeSession() {
        timeline.push('closeSession:start');
        return new Promise<BackendResult<void>>((resolve) => {
          resolveClose = () => {
            timeline.push('closeSession:done');
            resolve({ ok: true, value: undefined });
          };
        });
      },
    });
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      settleTimeoutMs: 5_000,
    });
    const gate = service.asGate();
    grantViaChallenge(service, sessionA, 1, ['capture', 'input']);

    const auth = await gate.authorize(sessionA, 'input', undefined, 'typeText');
    if (!auth.ok) throw new Error('expected auth');
    timeline.push('op:start');
    auth.signal.addEventListener('abort', () => timeline.push('op:aborted'));

    const deferredOpPromise = new Promise<void>((resolve) => {
      resolveDeferredOp = () => {
        if (!auth.signal.aborted) {
          timeline.push('effect:applied');
        }
        auth.release();
        timeline.push('op:settled');
        resolve();
      };
    });

    timeline.push('revoke:start');
    let revokeResolved = false;
    const revokePromise = service.revoke('user-stop').then(() => {
      revokeResolved = true;
      timeline.push('revoke:resolved');
    });

    await flushMicrotasks();
    // Stop MUST NOT have called closeSession or resolved while deferred op is unsettled.
    expect(timeline).toEqual(['op:start', 'revoke:start', 'op:aborted']);
    expect(revokeResolved).toBe(false);

    // Settle deferred op -> closeSession starts, Stop still waits for closeSession.
    resolveDeferredOp?.();
    await deferredOpPromise;
    await flushMicrotasks();
    expect(timeline).toEqual([
      'op:start',
      'revoke:start',
      'op:aborted',
      'op:settled',
      'closeSession:start',
    ]);
    expect(revokeResolved).toBe(false);

    // Complete closeSession -> Stop resolves.
    resolveClose?.();
    await revokePromise;
    expect(revokeResolved).toBe(true);
    expect(service.getState().status).toBe('idle');
    expect(timeline).toEqual([
      'op:start',
      'revoke:start',
      'op:aborted',
      'op:settled',
      'closeSession:start',
      'closeSession:done',
      'revoke:resolved',
    ]);

    // Settle timeout keeps state revoking and refuses new grants until settled and retried.
    jest.useFakeTimers();
    const stubbornBackend = createFakeGrantBackend();
    const timeoutService = new DesktopGrantService({
      backend: stubbornBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      settleTimeoutMs: 500,
    });
    grantViaChallenge(timeoutService, sessionA, 1, ['capture']);
    const stubbornAuth = await timeoutService
      .asGate()
      .authorize(sessionA, 'capture');
    if (!stubbornAuth.ok) throw new Error('expected stubbornAuth');

    const timedOutStop = timeoutService.revoke('user-stop');
    jest.advanceTimersByTime(500);
    await timedOutStop;
    expect(timeoutService.getState().status).toBe('revoking');
    expect(
      timeoutService.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });

    // Once stubborn op finally releases and Stop retries, state unlocks to idle.
    stubbornAuth.release();
    await timeoutService.revoke('user-stop');
    expect(timeoutService.getState().status).toBe('idle');
  });

  it('reserves paused handoff synchronously, settles old work before drain, binds one-use handoffId+gen, revokes on timeout, and returns lease on cancel', async () => {
    jest.useFakeTimers();
    let nowMs = 50_000;
    const timeline: string[] = [];
    let resolveDrain: (() => void) | undefined;
    let resolveWindow: (() => void) | undefined;

    const backend = createFakeGrantBackend({
      async drainInput(s, signal) {
        timeline.push(`drain:start:${signal?.aborted}`);
        return new Promise<BackendResult<void>>((resolve) => {
          resolveDrain = () => {
            if (!signal?.aborted) {
              backend.drainedSessions.push(s);
              timeline.push('drain:applied');
            }
            resolve({ ok: true, value: undefined });
          };
        });
      },
      async readActiveWindow(signal) {
        timeline.push(`window:start:${signal?.aborted}`);
        return new Promise<BackendResult<DesktopActiveWindow>>((resolve) => {
          resolveWindow = () => {
            timeline.push('window:done');
            resolve({
              ok: true,
              value: { title: 'Vault Login', application: 'Browser' },
            });
          };
        });
      },
    });

    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
      handoffTimeoutMs: DEFAULT_HANDOFF_TIMEOUT_MS,
    });
    const gate = service.asGate();
    grantViaChallenge(service, sessionA, 2, ['capture', 'input']);
    const auth = await gate.authorize(sessionA, 'input', undefined, 'click');
    if (!auth.ok) throw new Error('expected auth');
    auth.release();

    // Start an in-flight op before handoff.
    const inFlight = await gate.authorize(
      sessionA,
      'input',
      undefined,
      'typeText',
    );
    if (!inFlight.ok) throw new Error('expected inFlight');
    inFlight.signal.addEventListener('abort', () =>
      timeline.push('op:aborted'),
    );

    // Begin handoff: state is IMMEDIATELY 'handoff' synchronously before awaits!
    const handoffPromise = service.beginHandoff(sessionA, 2, DESKTOP_SOURCE);
    expect(service.getState().status).toBe('handoff');
    expect(inFlight.signal.aborted).toBe(true);

    // Concurrent beginHandoff and authorize refused immediately while drain/target pending.
    expect(
      await service.beginHandoff(sessionA, 2, DESKTOP_SOURCE),
    ).toMatchObject({
      ok: false,
      refusal: { reason: 'paused-for-user' },
    });
    expect(await gate.authorize(sessionA, 'capture')).toMatchObject({
      ok: false,
      reason: 'paused-for-user',
    });
    expect(await gate.authorize(sessionA, 'input')).toMatchObject({
      ok: false,
      reason: 'paused-for-user',
    });

    // Release old work -> drain starts; complete drain -> readActiveWindow starts; complete window -> handoff ready.
    inFlight.release();
    await flushMicrotasks();
    expect(timeline).toEqual(['op:aborted', 'drain:start:false']);

    resolveDrain?.();
    await flushMicrotasks();
    expect(timeline).toEqual([
      'op:aborted',
      'drain:start:false',
      'drain:applied',
      'window:start:false',
    ]);

    resolveWindow?.();
    const handoff1 = mustOk(await handoffPromise, 'handoff1');
    expect(service.getState().handoffId).toBe(handoff1.handoffId);
    expect(service.getState().handoffGeneration).toBe(2);
    expect(service.getState().handoffHint).toBe(DESKTOP_HANDOFF_HINT_ID);
    expect(JSON.stringify(service.getState())).not.toContain('Vault Login');
    expect(JSON.stringify(handoff1)).not.toContain('Vault Login');
    expect(
      mustOk(service.getLocalHandoffTarget(DESKTOP_SOURCE), 'target'),
    ).toEqual({
      title: 'Vault Login',
      application: 'Browser',
    });

    // Wrong handoffId or generation refused.
    expect(
      service.resumeFromHandoff('wrong-id', 2, DESKTOP_SOURCE),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(
      service.resumeFromHandoff(handoff1.handoffId, 99, DESKTOP_SOURCE),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    // Resume succeeds once; replay fails.
    const outcome1Promise = handoff1.waitForOutcome();
    expect(
      mustOk(
        service.resumeFromHandoff(handoff1.handoffId, 2, DESKTOP_SOURCE),
        'resume1',
      ),
    ).toBe('entered');
    expect(await outcome1Promise).toBe('entered');
    expect(
      service.resumeFromHandoff(handoff1.handoffId, 2, DESKTOP_SOURCE),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(service.getState().captureEpoch).toBe(1);

    // Cancel returns lease with bumped captureEpoch and refused outcome.
    const instantBackend = createFakeGrantBackend();
    const service2 = new DesktopGrantService({
      backend: instantBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => nowMs,
      handoffTimeoutMs: DEFAULT_HANDOFF_TIMEOUT_MS,
    });
    const gate2 = service2.asGate();
    grantViaChallenge(service2, sessionA, 2, ['capture', 'input']);
    const auth2 = await gate2.authorize(sessionA, 'input', undefined, 'click');
    if (auth2.ok) auth2.release();

    const handoff2 = mustOk(
      await service2.beginHandoff(sessionA, 2, DESKTOP_SOURCE),
      'handoff2',
    );
    const outcome2Promise = handoff2.waitForOutcome();
    expect(
      mustOk(
        service2.cancelHandoff(handoff2.handoffId, 2, DESKTOP_SOURCE),
        'cancel',
      ),
    ).toBe('refused');
    expect(await outcome2Promise).toBe('refused');
    expect(service2.getState().status).toBe('granted');
    expect(service2.getState().captureEpoch).toBe(1);
    expect(
      await gate2.authorize(sessionA, 'input', undefined, 'movePointer'),
    ).toMatchObject({ ok: false, reason: 'stale-capture' });

    // Handoff TIMEOUT revokes the WHOLE grant (reason handoff-timeout, result refused, needs new consent).
    const handoff3 = mustOk(
      await service2.beginHandoff(sessionA, 2, DESKTOP_SOURCE),
      'handoff3',
    );
    const outcome3Promise = handoff3.waitForOutcome();
    nowMs += DEFAULT_HANDOFF_TIMEOUT_MS;
    jest.advanceTimersByTime(DEFAULT_HANDOFF_TIMEOUT_MS);
    await flushMicrotasks();

    expect(await outcome3Promise).toBe('refused');
    expect(service2.getState().status).toBe('idle');
    expect(instantBackend.closedSessions).toEqual([sessionA]);
    expect(
      service2.resumeFromHandoff(handoff3.handoffId, 2, DESKTOP_SOURCE),
    ).toMatchObject({ ok: false, refusal: { reason: 'expired' } });
    expect(await gate2.authorize(sessionA, 'capture')).toMatchObject({
      ok: false,
      reason: 'revoked',
    });
    expect(await gate2.authorize(sessionA, 'input')).toMatchObject({
      ok: false,
      reason: 'revoked',
    });
  });

  it('deep-freezes detached public snapshots, suppresses obsolete reentrant events, contains async listener rejections, and handles reentrant Stop during acquisition', async () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const gate = service.asGate();
    grantViaChallenge(service, sessionA, 1, ['capture', 'input']);

    const snap = service.getState();
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.classes)).toBe(true);
    expect(() => {
      (snap as { status: string }).status = 'idle';
    }).toThrow();

    const listener1Events: DesktopGrantState['status'][] = [];
    const listener2Events: DesktopGrantState['status'][] = [];
    let triggerReentrantStop = true;

    service.onStateChange(async (state) => {
      expect(Object.isFrozen(state)).toBe(true);
      listener1Events.push(state.status);
      if (triggerReentrantStop && state.status === 'granted' && state.holder) {
        triggerReentrantStop = false;
        void service.revoke('user-stop');
      }
      throw new Error('async listener failure must be contained');
    });
    service.onStateChange((state) => {
      listener2Events.push(state.status);
    });

    // First acquisition triggers listener1 -> calls revoke() synchronously before returning -> authorize returns fixed 'revoked' refusal!
    const authRes = await gate.authorize(sessionA, 'input', undefined, 'click');
    expect(authRes).toMatchObject({
      ok: false,
      reason: 'revoked',
      message: getRefusalMessage('revoked'),
    });

    await flushMicrotasks();
    // Listener 2 MUST NOT see the obsolete 'granted' (with holder) snapshot after listener 1 revoked!
    expect(listener1Events).toEqual(['granted', 'revoking', 'idle']);
    expect(listener2Events).toEqual(['revoking', 'idle']);
  });

  it('enforces structural separation of DesktopGrantGate from DesktopGrantService and isolates captureEpoch per session', async () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });

    // @ts-expect-error DesktopGrantService must NOT satisfy DesktopGrantGate structurally
    const _mustFail: DesktopGrantGate = service;
    void _mustFail;

    // @ts-expect-error Structural substitute with authorize only must NOT satisfy DesktopGrantGate
    const _structuralOnly: DesktopGrantGate = {
      async authorize() {
        return { ok: false, reason: 'revoked', message: 'revoked' };
      },
    };
    void _structuralOnly;

    const _stringBrand: DesktopGrantGate = {
      // @ts-expect-error Public string brand literal must NOT satisfy sealed DesktopGrantGate
      __desktopGrantGateBrand: 'DesktopGrantGate',
      async authorize() {
        return { ok: false, reason: 'revoked', message: 'revoked' };
      },
    };
    void _stringBrand;

    const gate: DesktopGrantGate = service.asGate();
    // @ts-expect-error resumeFromHandoff exists only on DesktopGrantPort, never on DesktopGrantGate
    void gate.resumeFromHandoff;
    // @ts-expect-error cancelHandoff exists only on DesktopGrantPort, never on DesktopGrantGate
    void gate.cancelHandoff;
    expect(Object.keys(gate)).toEqual(['authorize']);
    expect(Object.isFrozen(gate)).toBe(true);

    grantViaChallenge(service, sessionA, 1, ['capture', 'input']);
    const authA = await gate.authorize(sessionA, 'input', undefined, 'click');
    if (authA.ok) authA.release();
    const handoffA = mustOk(
      await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
      'handoffA',
    );
    mustOk(
      service.resumeFromHandoff(handoffA.handoffId, 1, DESKTOP_SOURCE),
      'resumeA',
    );
    expect(service.getState().captureEpoch).toBe(1);
    await service.endSession(sessionA, 1);

    grantViaChallenge(service, sessionB, 1, ['capture', 'input']);
    expect(service.getState().captureEpoch).toBe(0);
    const authB = await gate.authorize(
      sessionB,
      'input',
      undefined,
      'movePointer',
    );
    expect(authB.ok).toBe(true);
    if (authB.ok) {
      expect(authB.captureEpoch).toBe(0);
      authB.release();
    }
  });

  it('rejects handle reuse across generations, ignores stale-generation endSession, preserves revoked tombstones, and ignores obsolete timer callbacks', async () => {
    const backend = createFakeGrantBackend();
    const savedCallbacks: Array<{ cb: () => void; cleared: boolean }> = [];
    const customTimers: DesktopGrantTimers = {
      setTimeout(cb) {
        const entry = { cb, cleared: false };
        savedCallbacks.push(entry);
        return entry;
      },
      clearTimeout(handle) {
        (handle as { cleared: boolean }).cleared = true;
      },
    };
    let nowMs = 1_000;
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      timers: customTimers,
      now: () => nowMs,
      idleTimeoutMs: 10_000,
    });
    const gate = service.asGate();

    grantViaChallenge(service, sessionA, 1, ['capture']);
    const firstIdleCb = savedCallbacks[savedCallbacks.length - 1];

    // Advance 5s and authorize -> resets idle timer in the SAME epoch (epoch 0).
    nowMs += 5_000;
    const auth = await gate.authorize(sessionA, 'capture');
    if (auth.ok) auth.release();
    expect(firstIdleCb.cleared).toBe(true);

    // Invoking the saved obsolete timer callback in the same epoch must NOT expire the newer timer!
    firstIdleCb.cb();
    expect(service.getState().status).toBe('granted');

    // Late endSession from wrong generation is ignored; matching generation ends and preserves 'revoked' tombstone.
    await service.endSession(sessionA, 99);
    expect(service.getState().status).toBe('granted');

    await service.endSession(sessionA, 1);
    expect(service.getState().status).toBe('idle');
    expect(await gate.authorize(sessionA, 'capture')).toMatchObject({
      ok: false,
      reason: 'revoked',
    });

    // All scheduled timers must be cleared after endSession/revoke.
    for (const entry of savedCallbacks) {
      expect(entry.cleared).toBe(true);
    }

    // Reusing sessionA handle with a different sessionGeneration (2) is refused.
    expect(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 2, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    // Distinct handle per generation works cleanly.
    grantViaChallenge(service, sessionA2, 2, ['capture']);
    await service.endSession(sessionA2, 2);
    grantViaChallenge(service, sessionA3, 3, ['capture']);
    expect(service.getState().status).toBe('granted');
  });

  it('rejects null/malformed records, unsafe integers, invalid timeout options, and invalid clocks', () => {
    const backend = createFakeGrantBackend();
    for (const badTimeout of [0, -10, 1.5, Number.NaN, 2_147_483_648]) {
      expect(
        () =>
          new DesktopGrantService({
            backend,
            approvalGuardProbe: READY_PROBE,
            auditLog: createNoopAuditLog(),
            idleTimeoutMs: badTimeout,
          }),
      ).toThrow();
    }

    let clockValue = 1_000;
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      now: () => clockValue,
    });

    expect(
      service.requestChallenge(
        null as unknown as Parameters<
          DesktopGrantService['requestChallenge']
        >[0],
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(
      service.answerChallenge(
        null as unknown as Parameters<
          DesktopGrantService['answerChallenge']
        >[0],
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(
      service.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: Number.MAX_SAFE_INTEGER + 1,
          classes: ['capture'],
        },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    clockValue = Number.NaN;
    expect(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });
  });

  it('keeps revoking/idle listener Stops isolated: revoking listener joins barrier, idle listener starts new barrier for B', async () => {
    let closeCountA = 0;
    let closeCountB = 0;
    const backend = createFakeGrantBackend({
      async closeSession(s) {
        if (s === sessionA) closeCountA += 1;
        if (s === sessionB) closeCountB += 1;
        return { ok: true, value: undefined };
      },
    });
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });

    grantViaChallenge(service, sessionA, 1, ['capture']);
    let revokingStopPromise: Promise<unknown> | undefined;
    let idleHandled = false;

    service.onStateChange((state) => {
      if (state.status === 'revoking' && !revokingStopPromise) {
        revokingStopPromise = service.revoke('user-takeover');
      }
      if (state.status === 'idle' && !idleHandled) {
        idleHandled = true;
        grantViaChallenge(service, sessionB, 1, ['capture']);
        void service.revoke('user-stop');
      }
    });

    const stopA = await service.revoke('user-stop');
    expect(stopA).toEqual({ ok: true, value: undefined });
    await flushMicrotasks();
    if (revokingStopPromise) {
      await revokingStopPromise;
    }
    await flushMicrotasks();

    expect(closeCountA).toBe(1);
    expect(closeCountB).toBe(1);
    expect(service.getState().status).toBe('idle');
  });

  it('detaches and settles handoff waiters before notification across nested handoff and nested Stop for both resume and cancel', async () => {
    for (const action of ['resume', 'cancel'] as const) {
      const expectedOutcome = action === 'resume' ? 'entered' : 'refused';

      // Case 1: listener starts a second handoff upon seeing granted after resume/cancel.
      const backend1 = createFakeGrantBackend();
      const service1 = new DesktopGrantService({
        backend: backend1,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      const gate1 = service1.asGate();
      grantViaChallenge(service1, sessionA, 1, ['capture', 'input']);
      const a1 = await gate1.authorize(sessionA, 'input', undefined, 'click');
      if (a1.ok) a1.release();

      const ho1 = mustOk(
        await service1.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
        'ho1',
      );
      const outcome1Promise = ho1.waitForOutcome();

      let nestedPromise:
        ReturnType<DesktopGrantService['beginHandoff']> | undefined;
      let startedNested = false;
      service1.onStateChange((s) => {
        if (!startedNested && s.status === 'granted' && s.captureEpoch === 1) {
          startedNested = true;
          nestedPromise = service1.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
        }
      });

      const answer1 =
        action === 'resume'
          ? service1.resumeFromHandoff(ho1.handoffId, 1, DESKTOP_SOURCE)
          : service1.cancelHandoff(ho1.handoffId, 1, DESKTOP_SOURCE);
      expect(mustOk(answer1, `${action}1`)).toBe(expectedOutcome);
      expect(await outcome1Promise).toBe(expectedOutcome);

      await flushMicrotasks();
      expect(nestedPromise).toBeDefined();
      if (!nestedPromise) throw new Error('expected nestedPromise');
      const ho2 = mustOk(await nestedPromise, 'ho2');
      let ho2Settled = false;
      const ho2Promise = ho2.waitForOutcome().then((res) => {
        ho2Settled = true;
        return res;
      });
      await flushMicrotasks();
      expect(ho2Settled).toBe(false);
      mustOk(
        service1.cancelHandoff(ho2.handoffId, 1, DESKTOP_SOURCE),
        'cancel nested ho2',
      );
      expect(await ho2Promise).toBe('refused');

      // Case 2: listener calls nested Stop upon seeing granted after resume/cancel.
      const service2 = new DesktopGrantService({
        backend: createFakeGrantBackend(),
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      const gate2 = service2.asGate();
      grantViaChallenge(service2, sessionA, 1, ['capture', 'input']);
      const a2 = await gate2.authorize(sessionA, 'input', undefined, 'click');
      if (a2.ok) a2.release();

      const hoStop = mustOk(
        await service2.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
        'hoStop',
      );
      const outcomeStopPromise = hoStop.waitForOutcome();
      let triggeredStop = false;
      service2.onStateChange((s) => {
        if (!triggeredStop && s.status === 'granted' && s.captureEpoch === 1) {
          triggeredStop = true;
          void service2.revoke('user-stop');
        }
      });

      const answer2 =
        action === 'resume'
          ? service2.resumeFromHandoff(hoStop.handoffId, 1, DESKTOP_SOURCE)
          : service2.cancelHandoff(hoStop.handoffId, 1, DESKTOP_SOURCE);
      expect(mustOk(answer2, `${action} with nested stop`)).toBe(
        expectedOutcome,
      );
      expect(await outcomeStopPromise).toBe(expectedOutcome);
      await flushMicrotasks();
      expect(service2.getState().status).toBe('idle');
    }
  });

  it('bounds hung closeSession with closeTimeoutMs, invokes terminate(), exposes recoveryHint restart-required, and retries cleanly', async () => {
    jest.useFakeTimers();

    // 1. terminate absent: hung closeSession -> stays revoking, recoveryHint: restart-required, Stop returns backend-failure;
    // a later successful close MUST NOT publish idle while the first close is still live; once the first settles, next Stop retries and recovers to idle.
    let closeCalls = 0;
    let hangClose = true;
    let resolveFirstClose: ((res: BackendResult<void>) => void) | undefined;
    const noTermBackend = createFakeGrantBackend({
      async closeSession() {
        closeCalls += 1;
        if (hangClose) {
          return new Promise<BackendResult<void>>((resolve) => {
            resolveFirstClose = resolve;
          });
        }
        return { ok: true, value: undefined };
      },
    });
    const svc1 = new DesktopGrantService({
      backend: noTermBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 200,
    });
    grantViaChallenge(svc1, sessionA, 1, ['capture']);

    const stop1Promise = svc1.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(200);
    const stop1Res = await stop1Promise;

    expect(closeCalls).toBe(1);
    expect(stop1Res).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svc1.getState().status).toBe('revoking');
    expect(svc1.getState().recoveryHint).toBe('restart-required');
    expect(
      svc1.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });

    // Next Stop retries closeSession (#2 returns ok) while #1 is STILL live -> MUST NOT publish idle!
    hangClose = false;
    const retryWhileFirstLive = await svc1.revoke('user-stop');
    expect(closeCalls).toBe(2);
    expect(retryWhileFirstLive).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svc1.getState().status).toBe('revoking');
    expect(svc1.getState().recoveryHint).toBe('restart-required');

    // Settle the first close call, then next Stop retries (#3) and recovers to idle.
    resolveFirstClose?.({ ok: true, value: undefined });
    await flushMicrotasks();
    const retryRes = await svc1.revoke('user-stop');
    expect(closeCalls).toBe(3);
    expect(retryRes).toEqual({ ok: true, value: undefined });
    expect(svc1.getState().status).toBe('idle');
    expect(svc1.getState().recoveryHint).toBeUndefined();

    // 2. terminate present and succeeds -> isolation confirmed, resets to idle.
    const terminatedSessions: SessionHandle[] = [];
    const termSuccessBackend = createFakeGrantBackend({
      async closeSession() {
        return new Promise<BackendResult<void>>(() => undefined);
      },
      async terminate(s) {
        terminatedSessions.push(s);
        return { ok: true, value: undefined };
      },
    });
    const svc2 = new DesktopGrantService({
      backend: termSuccessBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 200,
    });
    grantViaChallenge(svc2, sessionA, 1, ['capture']);
    const stop2Promise = svc2.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(200);
    const stop2Res = await stop2Promise;
    expect(terminatedSessions).toEqual([sessionA]);
    expect(stop2Res).toEqual({ ok: true, value: undefined });
    expect(svc2.getState().status).toBe('idle');
    expect(svc2.getState().recoveryHint).toBeUndefined();

    // 3. terminate present and fails -> stays revoking with recoveryHint restart-required.
    const termFailBackend = createFakeGrantBackend({
      async closeSession() {
        return new Promise<BackendResult<void>>(() => undefined);
      },
      async terminate() {
        return { ok: false, code: 'backend-failure' };
      },
    });
    const svc3 = new DesktopGrantService({
      backend: termFailBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 200,
    });
    grantViaChallenge(svc3, sessionA, 1, ['capture']);
    const stop3Promise = svc3.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(200);
    const stop3Res = await stop3Promise;
    expect(stop3Res).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svc3.getState().status).toBe('revoking');
    expect(svc3.getState().recoveryHint).toBe('restart-required');
  });

  it('audits beginHandoff durably before any backend call, requires drainInput, rechecks readiness, and resists getter traps', async () => {
    // 1. Rejected or hanging audit write refuses with zero backend calls (getCapabilities/drainInput/readActiveWindow).
    let backendCalls = 0;
    const countingBackend = createFakeGrantBackend({
      async getCapabilities() {
        backendCalls += 1;
        return createFakeGrantBackend().getCapabilities();
      },
      async drainInput() {
        backendCalls += 1;
        return { ok: true, value: undefined };
      },
      async readActiveWindow() {
        backendCalls += 1;
        return {
          ok: true,
          value: { title: 'Sign in', application: 'Browser' },
        };
      },
    });

    const rejectAudit = true;
    const auditEntries: DesktopAuditEntry[] = [];
    const flakyAudit: DesktopAuditWriter = {
      async append(entry) {
        if (rejectAudit) throw new Error('disk full');
        auditEntries.push(entry);
      },
    };
    const svcAudit = new DesktopGrantService({
      backend: countingBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: flakyAudit,
    });
    grantViaChallenge(svcAudit, sessionA, 1, ['capture', 'input']);
    const leaseAuth = await svcAudit.asGate().authorize(sessionA, 'input');
    if (leaseAuth.ok) leaseAuth.release();

    const rejectedHo = await svcAudit.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
    expect(rejectedHo).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(backendCalls).toBe(0);
    expect(svcAudit.getState().status).toBe('granted');

    // Hanging audit write past auditTimeoutMs also refuses with zero backend calls.
    jest.useFakeTimers();
    const hangingAuditSvc = new DesktopGrantService({
      backend: countingBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: {
        append: () => new Promise<void>(() => undefined),
      },
      auditTimeoutMs: 100,
    });
    grantViaChallenge(hangingAuditSvc, sessionA, 1, ['capture', 'input']);
    const leaseAuth2 = await hangingAuditSvc
      .asGate()
      .authorize(sessionA, 'input');
    if (leaseAuth2.ok) leaseAuth2.release();
    const hangHoPromise = hangingAuditSvc.beginHandoff(
      sessionA,
      1,
      DESKTOP_SOURCE,
    );
    await flushMicrotasks();
    jest.advanceTimersByTime(100);
    expect(await hangHoPromise).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(backendCalls).toBe(0);
    jest.useRealTimers();

    // 2. Missing drainInput refuses without calling readActiveWindow.
    const noDrainBackend = createFakeGrantBackend();
    delete (noDrainBackend as unknown as Record<string, unknown>)['drainInput'];
    const noDrainSvc = new DesktopGrantService({
      backend: noDrainBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    grantViaChallenge(noDrainSvc, sessionA, 1, ['capture', 'input']);
    const ndAuth = await noDrainSvc.asGate().authorize(sessionA, 'input');
    if (ndAuth.ok) ndAuth.release();
    expect(
      await noDrainSvc.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
    ).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(noDrainBackend.readActiveWindowCalls).toBe(0);

    // 3. Throwing / revoking getters on answerChallenge classes and readActiveWindow result do not commit or leak.
    const poisonedSvc = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const ch = mustOk(
      poisonedSvc.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture', 'input'],
        },
        DESKTOP_SOURCE,
      ),
      'ch',
    );
    const poisonedAnswer = {
      challengeId: ch.challengeId,
      session: sessionA,
      sessionGeneration: 1,
      epoch: ch.epoch,
      get classes(): ('capture' | 'input')[] {
        void poisonedSvc.revoke('user-stop');
        return ['capture'];
      },
    };
    expect(
      poisonedSvc.answerChallenge(poisonedAnswer, DESKTOP_SOURCE),
    ).toMatchObject({
      ok: false,
      refusal: { reason: 'revoked' },
    });
    await flushMicrotasks();

    // Throwing window result getter leaves state cleanly restored to granted, never stuck in handoff without ID.
    const throwingWindowSvc = new DesktopGrantService({
      backend: createFakeGrantBackend({
        async readActiveWindow() {
          const poisonedResult = {};
          Object.defineProperty(poisonedResult, 'ok', {
            get() {
              throw new Error('ECHO-SECRET-123 window getter');
            },
          });
          return poisonedResult as BackendResult<DesktopActiveWindow>;
        },
      }),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    grantViaChallenge(throwingWindowSvc, sessionA, 1, ['capture', 'input']);
    const twAuth = await throwingWindowSvc
      .asGate()
      .authorize(sessionA, 'input');
    if (twAuth.ok) twAuth.release();
    const twHo = await throwingWindowSvc.beginHandoff(
      sessionA,
      1,
      DESKTOP_SOURCE,
    );
    expect(twHo).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(JSON.stringify(twHo)).not.toContain('ECHO-SECRET-123');
    expect(throwingWindowSvc.getState().status).toBe('granted');
  });

  it('rejects session handle reuse after 256+ other sessions and binds generation on every authorize call', async () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const gate = service.asGate();

    grantViaChallenge(service, sessionA, 1, ['capture']);
    // Mismatched sessionGeneration on authorize is refused immediately.
    expect(
      await gate.authorize(
        sessionA,
        'capture',
        undefined,
        'listMonitors',
        undefined,
        99,
      ),
    ).toMatchObject({ ok: false, reason: 'revoked' });
    await service.endSession(sessionA, 1);

    // Cycle 260 other sessions to flush bounded LRU maps (>256).
    for (let i = 0; i < 260; i += 1) {
      const s = toSessionHandle(`other-session-${i}`);
      grantViaChallenge(service, s, 1, ['capture']);
      await service.endSession(s, 1);
    }

    // Reusing sessionA handle with generation 2 (or 1) MUST still be refused.
    expect(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 2, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(
      service.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
  });

  it('never leaks ECHO-SECRET-123 caller labels/approval names and stores effective agentId for denials', async () => {
    const ECHO = 'ECHO-SECRET-123';
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const listenerSnapshots: string[] = [];
    service.onStateChange((s) => listenerSnapshots.push(JSON.stringify(s)));

    const ch = mustOk(
      service.requestChallenge(
        {
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture'],
          agentName: ECHO,
          agentId: ECHO,
        },
        DESKTOP_SOURCE,
      ),
      'challenge',
    );
    const ans = mustOk(
      service.answerChallenge(
        {
          challengeId: ch.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture'],
          epoch: ch.epoch,
        },
        DESKTOP_SOURCE,
      ),
      'answer',
    );
    service.noteWaitingApproval(ECHO as unknown as DesktopWaitingApprovalKind);
    const authOk = await service.asGate().authorize(sessionA, 'capture');
    if (authOk.ok) authOk.release();

    // Denial (input not consented) MUST carry the session's effective host-issued agentId.
    const denial = await service.asGate().authorize(sessionA, 'input');
    expect(denial).toMatchObject({
      ok: false,
      reason: 'input-not-consented',
      sessionLabel: ch.sessionLabel,
      agentId: ch.agentId,
    });
    await flushMicrotasks();

    for (const serialized of [
      JSON.stringify(ch),
      JSON.stringify(ans),
      JSON.stringify(authOk),
      JSON.stringify(denial),
      JSON.stringify(service.getState()),
      ...listenerSnapshots,
    ]) {
      expect(serialized).not.toContain(ECHO);
    }
    expect(ch.agentId).toMatch(/^agent-[0-9a-f]{8,16}$/);
    expect(ans.agentId).toBe(ch.agentId);
  });

  it('unsubscribes timed-out settlement observers across Stop retries without leaking waiters', async () => {
    jest.useFakeTimers();
    const leakSvc = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      settleTimeoutMs: 50,
    });
    grantViaChallenge(leakSvc, sessionA, 1, ['capture']);
    const hungAuth = await leakSvc.asGate().authorize(sessionA, 'capture');
    if (!hungAuth.ok) throw new Error('expected hungAuth');

    for (let i = 0; i < 5; i += 1) {
      const stopAttempt = leakSvc.revoke('user-stop');
      await flushMicrotasks();
      jest.advanceTimersByTime(50);
      expect(await stopAttempt).toMatchObject({
        ok: false,
        refusal: { reason: 'backend-failure' },
      });
    }
    const opTracker = (
      leakSvc as unknown as {
        opTracker: { snapshot: () => Array<{ waiters: Set<() => void> }> };
      }
    ).opTracker;
    expect(opTracker.snapshot()).toHaveLength(1);
    expect(opTracker.snapshot()[0].waiters.size).toBe(0);
    hungAuth.release();
    expect(await leakSvc.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });
    jest.useRealTimers();
  });

  it('requires validated capture identity and known pointer target monitor for click/scroll after handoff', async () => {
    const backend = createFakeGrantBackend();
    const service = new DesktopGrantService({
      backend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const gate = service.asGate();
    grantViaChallenge(service, sessionA, 1, ['capture', 'input']);
    const initial = await gate.authorize(sessionA, 'input', undefined, 'click');
    if (initial.ok) initial.release();

    const ho = mustOk(
      await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
      'ho',
    );
    mustOk(
      service.resumeFromHandoff(ho.handoffId, 1, DESKTOP_SOURCE),
      'resume',
    );

    // Capture screen on m11111111 with invalid/partial proof -> rejected; valid full proof -> accepted.
    const capAuth = await gate.authorize(
      sessionA,
      'capture',
      undefined,
      'captureScreen',
    );
    expect(capAuth.ok).toBe(true);
    if (!capAuth.ok) throw new Error('expected capAuth');
    expect(
      capAuth.completeCapture?.({
        monitorId: 'm11111111',
        raster: { x: 0, y: 0, width: 100, height: 100 },
        physicalSize: { width: 200, height: 200 },
        mimeType: 'image/png',
        byteLength: 10,
      }),
    ).toBeUndefined();
    expect(
      capAuth.completeCapture?.({
        monitorId: 'm11111111',
        raster: { x: 0, y: 0, width: 200, height: 200 },
        physicalSize: { width: 200, height: 200 },
        mimeType: 'image/png',
        byteLength: 10,
      }),
    ).toMatch(/^cap-/);
    capAuth.release();

    // Claimed monitor on click WITHOUT prior movePointer MUST be refused with stale-capture!
    expect(
      await gate.authorize(sessionA, 'input', undefined, 'click', [
        'm11111111',
      ]),
    ).toMatchObject({ ok: false, reason: 'stale-capture' });
    expect(
      await gate.authorize(sessionA, 'input', undefined, 'scroll', [
        'm11111111',
      ]),
    ).toMatchObject({ ok: false, reason: 'stale-capture' });

    // movePointer on captured monitor confirms pointer target; then click succeeds.
    const moveAuth = await gate.authorize(
      sessionA,
      'input',
      undefined,
      'movePointer',
    );
    expect(moveAuth.ok).toBe(true);
    if (!moveAuth.ok) throw new Error('expected moveAuth');
    expect(moveAuth.verifyTargetMonitors?.(['m11111111'])).toBeUndefined();
    moveAuth.confirmPointerTarget?.('m11111111');
    moveAuth.release();

    const clickAuth = await gate.authorize(
      sessionA,
      'input',
      undefined,
      'click',
    );
    expect(clickAuth.ok).toBe(true);
    if (clickAuth.ok) clickAuth.release();
  });

  it('r3-1: contains throwing ok getters on closeSession/terminate and throwing clearTimeout without hanging or unhandled rejections', async () => {
    let throwOkOnClose = true;
    const closePoisonBackend = createFakeGrantBackend({
      async closeSession() {
        if (throwOkOnClose) {
          const odd = {};
          Object.defineProperty(odd, 'ok', {
            get() {
              throw new Error('ok getter boom');
            },
          });
          return odd as BackendResult<void>;
        }
        return { ok: true, value: undefined };
      },
    });
    const svc1 = new DesktopGrantService({
      backend: closePoisonBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    grantViaChallenge(svc1, sessionA, 1, ['capture']);
    const stop1 = await svc1.revoke('user-stop');
    expect(stop1).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svc1.getState().status).toBe('revoking');
    expect(
      svc1.requestChallenge(
        { session: sessionB, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });

    throwOkOnClose = false;
    expect(await svc1.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });
    expect(svc1.getState().status).toBe('idle');

    // Throwing ok getter on terminate also settles cleanly as backend-failure.
    jest.useFakeTimers();
    const termPoisonBackend = createFakeGrantBackend({
      async closeSession() {
        return new Promise<BackendResult<void>>(() => undefined);
      },
      async terminate() {
        const odd = {};
        Object.defineProperty(odd, 'ok', {
          get() {
            throw new Error('terminate ok getter boom');
          },
        });
        return odd as BackendResult<void>;
      },
    });
    const svc2 = new DesktopGrantService({
      backend: termPoisonBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 100,
    });
    grantViaChallenge(svc2, sessionA, 1, ['capture']);
    const stop2Promise = svc2.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(100);
    expect(await stop2Promise).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svc2.getState().status).toBe('revoking');
    expect(svc2.getState().recoveryHint).toBe('restart-required');
    jest.useRealTimers();

    // Throwing clearTimeout during revoke cleanup never leaves Stop hanging or unhandled.
    jest.useFakeTimers();
    const throwingTimers: DesktopGrantTimers = {
      setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
      clearTimeout: () => {
        throw new Error('clearTimeout boom');
      },
    };
    const svc3 = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      timers: throwingTimers,
    });
    grantViaChallenge(svc3, sessionA, 1, ['capture']);
    expect(await svc3.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });
    expect(svc3.getState().status).toBe('idle');
    jest.useRealTimers();
  });

  it('r3-2 & r3-5: retains timed-out terminate, binds delayed close to barrier token, preserves terminate receiver, blocks isolation with unreleased ticket, and resolves hung drain/window on timeout', async () => {
    jest.useFakeTimers();

    // 1. Timed-out terminate keeps lifecycle live so later closeSession cannot publish idle until terminate settles.
    let resolveTerm!: (res: BackendResult<void>) => void;
    let hangClose2 = true;
    let termCount = 0;
    const termHangBackend = createFakeGrantBackend({
      async closeSession() {
        if (hangClose2) {
          return new Promise<BackendResult<void>>(() => undefined);
        }
        return { ok: true, value: undefined };
      },
      async terminate() {
        termCount += 1;
        if (termCount === 1) {
          return new Promise<BackendResult<void>>((resolve) => {
            resolveTerm = resolve;
          });
        }
        return { ok: true, value: undefined };
      },
    });
    const svcTerm = new DesktopGrantService({
      backend: termHangBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 100,
    });
    grantViaChallenge(svcTerm, sessionA, 1, ['capture']);
    const stopTerm1 = svcTerm.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(100); // closeSession times out
    await flushMicrotasks();
    jest.advanceTimersByTime(100); // terminate #1 times out
    expect(await stopTerm1).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });

    hangClose2 = false;
    // closeSession #2 returns ok while terminate #1 is still live -> MUST NOT publish idle!
    expect(await svcTerm.revoke('user-stop')).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svcTerm.getState().status).toBe('revoking');

    resolveTerm({ ok: true, value: undefined });
    await flushMicrotasks();
    expect(await svcTerm.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });
    expect(svcTerm.getState().status).toBe('idle');

    // 2. terminate() preserves backend receiver (`this`) and delayed close from old barrier does not affect reopened session.
    let resolveDelayedClose1!: (res: BackendResult<void>) => void;
    const receiverBackend = new (class extends Object {
      private readonly tag = 'ok-receiver';
      readonly terminated: SessionHandle[] = [];
      async getCapabilities() {
        return createFakeGrantBackend().getCapabilities();
      }
      async listMonitors() {
        return { ok: true as const, value: [] };
      }
      async captureScreen() {
        return { ok: false as const, code: 'unsupported' as const };
      }
      async captureRegion() {
        return { ok: false as const, code: 'unsupported' as const };
      }
      async movePointer() {
        return { ok: true as const, value: undefined };
      }
      async click() {
        return { ok: true as const, value: undefined };
      }
      async scroll() {
        return { ok: true as const, value: undefined };
      }
      async drag() {
        return { ok: true as const, value: undefined };
      }
      async pressKeys() {
        return { ok: true as const, value: undefined };
      }
      async typeText() {
        return { ok: true as const, value: undefined };
      }
      async readActiveWindow() {
        return {
          ok: true as const,
          value: { title: 'Sign in', application: 'Browser' },
        };
      }
      async drainInput() {
        return { ok: true as const, value: undefined };
      }
      async closeSession() {
        return new Promise<BackendResult<void>>((resolve) => {
          resolveDelayedClose1 = resolve;
        });
      }
      async terminate(s: SessionHandle): Promise<BackendResult<void>> {
        if (this.tag !== 'ok-receiver') {
          throw new Error('receiver lost');
        }
        this.terminated.push(s);
        return { ok: true, value: undefined };
      }
    })();
    const svcRecv = new DesktopGrantService({
      backend: receiverBackend as unknown as DesktopBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      closeTimeoutMs: 100,
    });
    grantViaChallenge(svcRecv, sessionA, 1, ['capture']);
    const stopRecv = svcRecv.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(100);
    expect(await stopRecv).toEqual({ ok: true, value: undefined });
    expect(receiverBackend.terminated).toEqual([sessionA]);
    expect(svcRecv.getState().status).toBe('idle');

    // Reopen sessionA with new generation (2), then resolve delayed close #1 -> replacement remains granted!
    grantViaChallenge(svcRecv, sessionA, 2, ['capture']);
    resolveDelayedClose1({ ok: true, value: undefined });
    await flushMicrotasks();
    expect(svcRecv.getState().status).toBe('granted');

    // 3. Even successful terminate cannot clear an unreleased ticket.
    const ticketBackend = createFakeGrantBackend({
      async terminate() {
        return { ok: true, value: undefined };
      },
    });
    const svcTicket = new DesktopGrantService({
      backend: ticketBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      settleTimeoutMs: 50,
    });
    grantViaChallenge(svcTicket, sessionA, 1, ['capture']);
    const unreleased = await svcTicket.asGate().authorize(sessionA, 'capture');
    if (!unreleased.ok) throw new Error('expected auth');
    const stopUnreleased = svcTicket.revoke('user-stop');
    await flushMicrotasks();
    jest.advanceTimersByTime(50);
    expect(await stopUnreleased).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(svcTicket.getState().status).toBe('revoking');
    unreleased.release();
    expect(await svcTicket.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });

    // 4. Both backend waits return on handoff timeout while real work remains tracked.
    for (const method of ['drainInput', 'readActiveWindow'] as const) {
      let resolveHungDrain!: (res: BackendResult<void>) => void;
      const hungDrainBackend = createFakeGrantBackend({
        async [method]() {
          return new Promise<BackendResult<void>>((resolve) => {
            resolveHungDrain = resolve;
          });
        },
      });
      const svcDrain = new DesktopGrantService({
        backend: hungDrainBackend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        handoffTimeoutMs: 200,
        settleTimeoutMs: 100,
      });
      grantViaChallenge(svcDrain, sessionA, 1, ['capture', 'input']);
      const da = await svcDrain.asGate().authorize(sessionA, 'input');
      if (da.ok) da.release();
      const hoDrainPromise = svcDrain.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
      await flushMicrotasks();
      jest.advanceTimersByTime(200);
      await flushMicrotasks();
      expect(await hoDrainPromise).toMatchObject({
        ok: false,
        refusal: { reason: 'revoked' },
      });
      resolveHungDrain({ ok: true, value: undefined });
      await flushMicrotasks();
      expect(await svcDrain.revoke('user-stop')).toEqual({
        ok: true,
        value: undefined,
      });
    }
    jest.useRealTimers();
  });

  it('r3-3: checks CAS synchronously after probe and window read so Stop in title getter or probe blocks commitReady and drain/window', async () => {
    // 1. Window title getter queuing Stop must not let commitReady republish handoff or return success.
    const svc1Holder: { svc?: DesktopGrantService } = {};
    const getterWindowBackend = createFakeGrantBackend({
      async readActiveWindow() {
        const poisoned = { application: 'Browser' };
        Object.defineProperty(poisoned, 'title', {
          get() {
            void svc1Holder.svc?.revoke('user-stop');
            return 'Portal Login';
          },
        });
        return {
          ok: true,
          value: poisoned as DesktopActiveWindow,
        };
      },
    });
    const svc1 = new DesktopGrantService({
      backend: getterWindowBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    svc1Holder.svc = svc1;
    grantViaChallenge(svc1, sessionA, 1, ['capture', 'input']);
    const a1 = await svc1.asGate().authorize(sessionA, 'input');
    if (a1.ok) a1.release();

    const ho1 = await svc1.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
    expect(ho1).toMatchObject({
      ok: false,
      refusal: { reason: 'revoked' },
    });
    await flushMicrotasks();
    expect(svc1.getState().status).toBe('idle');

    // 2. Probe calling Stop and returning true must NOT start drainInput or readActiveWindow.
    let stopOnProbe = false;
    let drainRan = false;
    let windowRan = false;
    const svc2Holder: { svc?: DesktopGrantService } = {};
    const probeStopBackend = createFakeGrantBackend({
      async getCapabilities() {
        const capabilities = await createFakeGrantBackend().getCapabilities();
        stopOnProbe = true;
        return capabilities;
      },
      async drainInput() {
        drainRan = true;
        return { ok: true, value: undefined };
      },
      async readActiveWindow() {
        windowRan = true;
        return {
          ok: true,
          value: { title: 'Login', application: 'Browser' },
        };
      },
    });
    const svc2 = new DesktopGrantService({
      backend: probeStopBackend,
      approvalGuardProbe: {
        isReady() {
          if (stopOnProbe) {
            stopOnProbe = false;
            void svc2Holder.svc?.revoke('user-stop');
          }
          return true;
        },
      },
      auditLog: createNoopAuditLog(),
    });
    svc2Holder.svc = svc2;
    grantViaChallenge(svc2, sessionA, 1, ['capture', 'input']);
    const a2 = await svc2.asGate().authorize(sessionA, 'input');
    if (a2.ok) a2.release();

    const ho2 = await svc2.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
    expect(ho2).toMatchObject({
      ok: false,
      refusal: { reason: 'revoked' },
    });
    expect(drainRan).toBe(false);
    expect(windowRan).toBe(false);
    await flushMicrotasks();
    expect(svc2.getState().status).toBe('idle');
  });

  it('r3-4 & r3-7: detaches waiter/timers before external hooks so Stop wins deterministically, defers drainInput lookup, and rolls back throwing setTimeout', async () => {
    // 1. Stop inside clearTimeout during Continue and Cancel wins deterministically (result refused).
    for (const action of ['resume', 'cancel'] as const) {
      let callStopInClear = false;
      const holder: { svc?: DesktopGrantService } = {};
      const stopOnClearTimers: DesktopGrantTimers = {
        setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
        clearTimeout: (h) => {
          globalThis.clearTimeout(h as ReturnType<typeof setTimeout>);
          if (callStopInClear) {
            callStopInClear = false;
            void holder.svc?.revoke('user-stop');
          }
        },
      };
      const svc = new DesktopGrantService({
        backend: createFakeGrantBackend(),
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        timers: stopOnClearTimers,
      });
      holder.svc = svc;
      grantViaChallenge(svc, sessionA, 1, ['capture', 'input']);
      const a = await svc.asGate().authorize(sessionA, 'input');
      if (a.ok) a.release();
      const ho = mustOk(
        await svc.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
        'ho',
      );
      const outcomePromise = ho.waitForOutcome();

      callStopInClear = true;
      const res =
        action === 'resume'
          ? svc.resumeFromHandoff(ho.handoffId, 1, DESKTOP_SOURCE)
          : svc.cancelHandoff(ho.handoffId, 1, DESKTOP_SOURCE);
      expect(res).toMatchObject({ ok: false, refusal: { reason: 'revoked' } });
      expect(await outcomePromise).toBe('refused');
      await flushMicrotasks();
      expect(svc.getState().status).toBe('idle');
    }

    // 2. Stop inside clearTimeout and idGenerator during answerChallenge must not leave consent active.
    for (const hook of ['clearTimeout', 'idGenerator'] as const) {
      let armStop = false;
      let seq = 0;
      const holder: { svc?: DesktopGrantService } = {};
      const svc = new DesktopGrantService({
        backend: createFakeGrantBackend(),
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        timers: {
          setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
          clearTimeout: (h) => {
            globalThis.clearTimeout(h as ReturnType<typeof setTimeout>);
            if (hook === 'clearTimeout' && armStop) {
              armStop = false;
              void holder.svc?.revoke('user-stop');
            }
          },
        },
        idGenerator: () => {
          seq += 1;
          if (hook === 'idGenerator' && armStop) {
            armStop = false;
            void holder.svc?.revoke('user-stop');
          }
          return `00000000000${seq}`;
        },
      });
      holder.svc = svc;
      const ch = mustOk(
        svc.requestChallenge(
          { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
          DESKTOP_SOURCE,
        ),
        'ch',
      );
      armStop = true;
      const ans = svc.answerChallenge(
        {
          challengeId: ch.challengeId,
          session: sessionA,
          sessionGeneration: 1,
          classes: ['capture'],
          epoch: ch.epoch,
        },
        DESKTOP_SOURCE,
      );
      expect(ans).toMatchObject({ ok: false, refusal: { reason: 'revoked' } });
      expect(svc.getState().status).not.toBe('granted');
      await flushMicrotasks();
      expect(svc.getState().status).toBe('idle');
    }

    // 3. drainInput getter starting competing handoff B is deferred until after reservation A, so B is refused paused-for-user.
    const svcDrainHolder: { svc?: DesktopGrantService } = {};
    let secondHandoffRes: unknown;
    const drainGetterBackend = createFakeGrantBackend();
    Object.defineProperty(drainGetterBackend, 'drainInput', {
      get() {
        secondHandoffRes = svcDrainHolder.svc?.beginHandoff(
          sessionA,
          1,
          DESKTOP_SOURCE,
        );
        return async () => ({ ok: true as const, value: undefined });
      },
    });
    const svcDrain = new DesktopGrantService({
      backend: drainGetterBackend,
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    svcDrainHolder.svc = svcDrain;
    grantViaChallenge(svcDrain, sessionA, 1, ['capture', 'input']);
    const ad = await svcDrain.asGate().authorize(sessionA, 'input');
    if (ad.ok) ad.release();
    const firstHo = mustOk(
      await svcDrain.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
      'firstHo',
    );
    expect(firstHo.handoffId).toMatch(/^dc-ho-/);
    expect(await secondHandoffRes).toMatchObject({
      ok: false,
      refusal: { reason: 'paused-for-user' },
    });

    // 4. Throwing setTimeout during beginHandoff revokes: the idle timer is already gone.
    let throwNextSetTimeout = false;
    const failTimerSvc = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
      timers: {
        setTimeout: (cb, ms) => {
          if (throwNextSetTimeout) {
            throw new Error('setTimeout boom');
          }
          return globalThis.setTimeout(cb, ms);
        },
        clearTimeout: (h) =>
          globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
      },
    });
    grantViaChallenge(failTimerSvc, sessionA, 1, ['capture', 'input']);
    const af = await failTimerSvc.asGate().authorize(sessionA, 'input');
    if (af.ok) af.release();
    throwNextSetTimeout = true;
    const failHo = await failTimerSvc.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
    throwNextSetTimeout = false;
    expect(failHo).toMatchObject({
      ok: false,
      refusal: { reason: 'backend-failure' },
    });
    expect(failTimerSvc.getState().status).not.toBe('granted');
    await flushMicrotasks();
    expect(failTimerSvc.getState().status).not.toBe('granted');
    expect(await failTimerSvc.revoke('user-stop')).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it('r3-6 & r3-8 & r3-9: contains throwing probe methods, retires ended handles immediately, requires new generation on renewable Stop, and bounds capture proof map', async () => {
    // A probe method that throws is covered here.
    let throwOnProbe = false;
    const flakyProbe: DesktopApprovalGuardProbe = {
      isReady() {
        if (throwOnProbe) throw new Error('probe failure');
        return true;
      },
    };
    const svcProbeThrow = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: flakyProbe,
      auditLog: createNoopAuditLog(),
    });
    grantViaChallenge(svcProbeThrow, sessionA, 1, ['capture']);
    svcProbeThrow.onStateChange((state) => {
      if (state.status === 'granted' && state.holder) throwOnProbe = true;
    });
    const authRes = await svcProbeThrow.asGate().authorize(sessionA, 'capture');
    expect(authRes).toMatchObject({ ok: false, reason: 'guard-missing' });
    expect(throwOnProbe).toBe(true);
    const tracker = (
      svcProbeThrow as unknown as { opTracker: { size: number } }
    ).opTracker;
    expect(tracker.size).toBe(0);

    // 2. Immediate reuse after endSession fails (same and newer generation), while renewable Stop allows new generation and ignores delayed endSession(gen1).
    const svcGen = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    grantViaChallenge(svcGen, sessionA, 1, ['capture', 'input']);
    await svcGen.revoke('user-stop');
    // Same generation (1) after renewable Stop MUST fail; new generation (2) succeeds.
    expect(
      svcGen.requestChallenge(
        { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    grantViaChallenge(svcGen, sessionA, 2, ['capture', 'input']);
    // Delayed endSession from gen 1 MUST NOT close replacement at gen 2.
    await svcGen.endSession(sessionA, 1);
    expect(svcGen.getState().status).toBe('granted');
    // Ending gen 2 permanently retires sessionA immediately (no 256-session eviction needed).
    await svcGen.endSession(sessionA, 2);
    expect(
      svcGen.requestChallenge(
        { session: sessionA, sessionGeneration: 2, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });
    expect(
      svcGen.requestChallenge(
        { session: sessionA, sessionGeneration: 3, classes: ['capture'] },
        DESKTOP_SOURCE,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'challenge-invalid' } });

    // 3. Bound capture proof map per session (cap 16, evicts oldest).
    const svcCapBound = new DesktopGrantService({
      backend: createFakeGrantBackend(),
      approvalGuardProbe: READY_PROBE,
      auditLog: createNoopAuditLog(),
    });
    const gateCap = svcCapBound.asGate();
    grantViaChallenge(svcCapBound, sessionB, 1, ['capture', 'input']);
    const initCap = await gateCap.authorize(sessionB, 'input');
    if (initCap.ok) initCap.release();
    const hoCap = mustOk(
      await svcCapBound.beginHandoff(sessionB, 1, DESKTOP_SOURCE),
      'hoCap',
    );
    mustOk(
      svcCapBound.resumeFromHandoff(hoCap.handoffId, 1, DESKTOP_SOURCE),
      'resumeCap',
    );

    for (let i = 1; i <= 20; i += 1) {
      const monitorId = `m${i.toString(16).padStart(8, '0')}`;
      const capA = await gateCap.authorize(
        sessionB,
        'capture',
        undefined,
        'captureScreen',
      );
      if (!capA.ok) throw new Error('expected capA');
      expect(
        capA.completeCapture?.({
          monitorId,
          raster: { x: 0, y: 0, width: 100, height: 100 },
          physicalSize: { width: 100, height: 100 },
          mimeType: 'image/png',
          byteLength: 10,
        }),
      ).toMatch(/^cap-/);
      capA.release();
    }
    // Oldest monitor (1) was evicted -> stale-capture; newest monitor (20) remains valid.
    expect(
      await gateCap.authorize(sessionB, 'input', undefined, 'movePointer', [
        'm00000001',
      ]),
    ).toMatchObject({ ok: false, reason: 'stale-capture' });
    const moveNewest = await gateCap.authorize(
      sessionB,
      'input',
      undefined,
      'movePointer',
      ['m00000014'],
    );
    expect(moveNewest.ok).toBe(true);
    if (moveNewest.ok) moveNewest.release();
  });

  describe('holder labels and teardown', () => {
    /** Timers that run one armed hook synchronously inside the named call. */
    function createHookedTimers(): {
      timers: DesktopGrantTimers;
      live: Map<number, { cb: () => void; ms: number }>;
      arm: (at: 'setTimeout' | 'clearTimeout', hook: () => void) => void;
    } {
      const live = new Map<number, { cb: () => void; ms: number }>();
      let seq = 0;
      let armed: { at: string; hook: () => void } | undefined;
      const fire = (at: string): void => {
        if (armed?.at !== at) return;
        const { hook } = armed;
        armed = undefined;
        hook();
      };
      return {
        live,
        arm: (at, hook) => {
          armed = { at, hook };
        },
        timers: {
          setTimeout: (cb, ms) => {
            fire('setTimeout');
            seq += 1;
            live.set(seq, { cb, ms });
            return seq;
          },
          clearTimeout: (h) => {
            live.delete(h as number);
            fire('clearTimeout');
          },
        },
      };
    }

    it.each([
      ['setTimeout', false],
      ['setTimeout', true],
      ['clearTimeout', false],
      ['clearTimeout', true],
    ] as const)(
      'Stop inside the idle-reset %s hook (lease already held: %s) never lets authorize write granted over revoking',
      async (at, leaseHeld) => {
        const hooked = createHookedTimers();
        const service = new DesktopGrantService({
          backend: createFakeGrantBackend({
            closeSession: async () => {
              throw new Error('close rejected');
            },
          }),
          approvalGuardProbe: READY_PROBE,
          auditLog: createNoopAuditLog(),
          now: () => 1_000,
          timers: hooked.timers,
        });
        grantViaChallenge(service, sessionA, 1, ['capture']);
        const gate = service.asGate();
        if (leaseHeld) {
          const first = await gate.authorize(sessionA, 'capture');
          if (!first.ok) throw new Error('expected first');
          first.release();
        }
        await flushMicrotasks();
        const seen: DesktopGrantState[] = [];
        service.onStateChange((state) => seen.push(state));

        let stop: Promise<unknown> | undefined;
        hooked.arm(at, () => {
          stop = service.revoke('user-stop');
        });
        const pending = gate.authorize(sessionA, 'capture');
        expect(stop).toBeDefined();
        expect(service.getState().status).toBe('revoking');

        expect(await pending).toMatchObject({ ok: false, reason: 'revoked' });
        expect(await stop).toMatchObject({
          ok: false,
          refusal: { reason: 'backend-failure' },
        });
        await flushMicrotasks();
        expect(service.getState()).toMatchObject({
          status: 'revoking',
          recoveryHint: 'restart-required',
        });
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((state) => state.status === 'revoking')).toBe(true);
        // No idle or challenge timer survives the Stop.
        expect(hooked.live.size).toBe(0);
      },
    );

    it.each(['guard', 'clock', 'id', 'idle-timer'] as const)(
      'restores the challenge timer with the remaining time when the final checks refuse (%s)',
      async (failure) => {
        const live = new Map<number, { cb: () => void; ms: number }>();
        let seq = 0;
        let answering = false;
        let timerCleared = false;
        let failSetTimeout = false;
        let nowMs = 1_000;
        const service = new DesktopGrantService({
          backend: createFakeGrantBackend(),
          approvalGuardProbe: {
            isReady: () => !(failure === 'guard' && timerCleared),
          },
          auditLog: createNoopAuditLog(),
          now: () => (failure === 'clock' && timerCleared ? Number.NaN : nowMs),
          challengeTtlMs: 10_000,
          idGenerator: () => {
            seq += 1;
            return failure === 'id' && answering ? '' : `0000000000${seq}`;
          },
          timers: {
            setTimeout: (cb, ms) => {
              if (failSetTimeout) {
                failSetTimeout = false;
                throw new Error('setTimeout failed');
              }
              seq += 1;
              live.set(seq, { cb, ms });
              return seq;
            },
            clearTimeout: (h) => {
              live.delete(h as number);
              timerCleared = answering;
            },
          },
        });
        const challenge = mustOk(
          service.requestChallenge(
            { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
            DESKTOP_SOURCE,
          ),
          'challenge',
        );
        nowMs = 4_000;
        answering = true;
        failSetTimeout = failure === 'idle-timer';
        const answer = service.answerChallenge(
          {
            challengeId: challenge.challengeId,
            session: sessionA,
            sessionGeneration: 1,
            classes: ['capture'],
            epoch: challenge.epoch,
          },
          DESKTOP_SOURCE,
        );
        answering = false;
        timerCleared = false;
        expect(answer).toMatchObject({
          ok: false,
          refusal: {
            reason: failure === 'guard' ? 'guard-missing' : 'backend-failure',
          },
        });
        expect(service.getState().status).toBe('challenge');
        expect([...live.values()].map((t) => t.ms)).toEqual([7_000]);

        // The timer itself, not a lazy read, publishes the expiry.
        await flushMicrotasks();
        const seen: string[] = [];
        service.onStateChange((state) => seen.push(state.status));
        [...live.values()][0].cb();
        await flushMicrotasks();
        expect(seen).toEqual(['idle']);
      },
    );

    it('closes the challenge when a refused answer cannot re-arm its timer', () => {
      let failTimers = false;
      const service = new DesktopGrantService({
        backend: createFakeGrantBackend(),
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        now: () => 1_000,
        timers: {
          setTimeout: () => {
            if (failTimers) throw new Error('setTimeout failed');
            return 1;
          },
          clearTimeout: () => undefined,
        },
      });
      const challenge = mustOk(
        service.requestChallenge(
          { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
          DESKTOP_SOURCE,
        ),
        'challenge',
      );
      failTimers = true;
      const answer = {
        challengeId: challenge.challengeId,
        session: sessionA,
        sessionGeneration: 1,
        classes: ['capture'] as const,
        epoch: challenge.epoch,
      };
      expect(service.answerChallenge(answer, DESKTOP_SOURCE)).toMatchObject({
        ok: false,
        refusal: { reason: 'backend-failure' },
      });
      expect(service.getState().status).toBe('idle');
      failTimers = false;
      expect(service.answerChallenge(answer, DESKTOP_SOURCE)).toMatchObject({
        ok: false,
        refusal: { reason: 'expired' },
      });
    });

    it('revokes instead of re-arming when Stop runs inside the restored challenge timer', async () => {
      const hooked = createHookedTimers();
      let guardReady = true;
      const service = new DesktopGrantService({
        backend: createFakeGrantBackend(),
        approvalGuardProbe: { isReady: () => guardReady },
        auditLog: createNoopAuditLog(),
        now: () => 1_000,
        timers: hooked.timers,
      });
      const challenge = mustOk(
        service.requestChallenge(
          { session: sessionA, sessionGeneration: 1, classes: ['capture'] },
          DESKTOP_SOURCE,
        ),
        'challenge',
      );
      // First setTimeout prepares the idle timer; the second restores the challenge.
      hooked.arm('setTimeout', () => {
        guardReady = false;
        hooked.arm('setTimeout', () => void service.revoke('user-stop'));
      });
      expect(
        service.answerChallenge(
          {
            challengeId: challenge.challengeId,
            session: sessionA,
            sessionGeneration: 1,
            classes: ['capture'],
            epoch: challenge.epoch,
          },
          DESKTOP_SOURCE,
        ),
      ).toMatchObject({ ok: false, refusal: { reason: 'revoked' } });
      await flushMicrotasks();
      expect(service.getState().status).toBe('idle');
      expect(hooked.live.size).toBe(0);
    });

    it('early guard and backend-failure denials audit the effective holder labels, and a throwing lookup keeps the denial', async () => {
      const entries: DesktopAuditEntry[] = [];
      const auditLog: DesktopAuditWriter = {
        append: async (entry) => {
          entries.push(entry);
        },
      };
      let guardReady = true;
      let nowMs = 1_000;
      const backend = createFakeGrantBackend();
      const service = new DesktopGrantService({
        backend,
        approvalGuardProbe: { isReady: () => guardReady },
        auditLog,
        now: () => nowMs,
      });
      const challenge = grantViaChallenge(service, sessionA, 1, ['input']);
      const control = new DesktopControlService(
        backend,
        'linux',
        service.asGate(),
        { auditLog, now: () => 1_000, getSessionGeneration: () => 1 },
      );
      const held = await service.asGate().authorize(sessionA, 'input');
      if (!held.ok) throw new Error('expected holder');
      held.release();
      const labels = {
        sessionLabel: challenge.sessionLabel,
        agentId: challenge.agentId,
      };

      guardReady = false;
      expect(
        await control.pressKeys(sessionA, { keys: ['Enter'] }),
      ).toMatchObject({ ok: false, error: { code: 'guard-missing' } });
      guardReady = true;
      nowMs = Number.NaN;
      expect(
        await control.pressKeys(sessionA, { keys: ['Enter'] }),
      ).toMatchObject({ ok: false, error: { code: 'backend-failure' } });
      expect(entries).toEqual([
        { ...labels, operation: 'pressKeys', outcome: 'failed' },
        { ...labels, operation: 'pressKeys', outcome: 'failed' },
      ]);

      guardReady = false;
      const lookup = jest
        .spyOn(DesktopGrantSessionStore.prototype, 'getEffectiveLabels')
        .mockImplementation(() => {
          throw new Error('lookup failed');
        });
      try {
        expect(
          await service.asGate().authorize(sessionA, 'input'),
        ).toMatchObject({ ok: false, reason: 'guard-missing' });
      } finally {
        lookup.mockRestore();
      }
      await service.revoke('user-stop');
    });
  });

  describe('a timer that cannot be armed', () => {
    function createWithTimers(overrides: Partial<DesktopBackend> = {}) {
      const timers = { broken: false };
      const backend = createFakeGrantBackend(overrides);
      const service = new DesktopGrantService({
        backend,
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
        timers: {
          setTimeout: (cb, ms) => {
            if (timers.broken) throw new Error('setTimeout boom');
            return globalThis.setTimeout(cb, ms);
          },
          clearTimeout: (h) =>
            globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
        },
      });
      grantViaChallenge(service, sessionA, 1);
      return { timers, backend, service };
    }

    it('denies the operation and revokes when the idle timer refresh fails', async () => {
      jest.useFakeTimers();
      const { timers, backend, service } = createWithTimers();

      timers.broken = true;
      const decision = await service.asGate().authorize(sessionA, 'input');
      expect(decision).toMatchObject({ ok: false, reason: 'backend-failure' });
      expect(service.getState().status).not.toBe('granted');

      await flushMicrotasks();
      expect(backend.closedSessions).toEqual([sessionA]);

      timers.broken = false;
      await jest.advanceTimersByTimeAsync(DEFAULT_IDLE_TIMEOUT_MS + 1);
      expect(service.getState().status).not.toBe('granted');
      expect(await service.asGate().authorize(sessionA, 'input')).toMatchObject(
        { ok: false },
      );
    });

    it('revokes when a failed handoff cannot re-arm the idle timer', async () => {
      const holder: { timers?: { broken: boolean } } = {};
      const { timers, backend, service } = createWithTimers({
        async readActiveWindow() {
          if (holder.timers) holder.timers.broken = true;
          return { ok: false, code: 'backend-failure' };
        },
      });
      holder.timers = timers;
      const auth = await service.asGate().authorize(sessionA, 'input');
      if (auth.ok) auth.release();

      expect(
        await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
      ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });
      expect(timers.broken).toBe(true);
      await flushMicrotasks();
      expect(service.getState().status).not.toBe('granted');
      expect(backend.closedSessions).toEqual([sessionA]);
    });

    it('revokes when the handoff timer cannot be armed', async () => {
      const { timers, backend, service } = createWithTimers();
      const auth = await service.asGate().authorize(sessionA, 'input');
      if (auth.ok) auth.release();

      timers.broken = true;
      expect(
        await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE),
      ).toMatchObject({ ok: false, refusal: { reason: 'backend-failure' } });
      await flushMicrotasks();
      expect(service.getState().status).not.toBe('granted');
      expect(backend.closedSessions).toEqual([sessionA]);
    });
  });

  describe('a close that fails before its timeout', () => {
    const failures: ReadonlyArray<
      readonly [string, () => Promise<BackendResult<void>>]
    > = [
      ['answers not ok', async () => ({ ok: false, code: 'backend-failure' })],
      ['rejects', () => Promise.reject(new Error('close boom'))],
    ];

    it.each(failures)(
      'terminates and returns to idle when closeSession %s',
      async (_name, closeSession) => {
        const terminate = jest.fn(async (): Promise<BackendResult<void>> => ({
          ok: true,
          value: undefined,
        }));
        const service = new DesktopGrantService({
          backend: createFakeGrantBackend({ closeSession, terminate }),
          approvalGuardProbe: READY_PROBE,
          auditLog: createNoopAuditLog(),
        });
        grantViaChallenge(service, sessionA, 1);
        expect(await service.revoke('user-stop')).toEqual({
          ok: true,
          value: undefined,
        });
        expect(terminate).toHaveBeenCalledTimes(1);
        expect(terminate).toHaveBeenCalledWith(sessionA);
        expect(service.getState().status).toBe('idle');
        expect(service.getState().recoveryHint).toBeUndefined();
      },
    );

    it.each(failures)(
      'asks for a restart when closeSession %s and terminate fails',
      async (_name, closeSession) => {
        const service = new DesktopGrantService({
          backend: createFakeGrantBackend({
            closeSession,
            terminate: async () => ({ ok: false, code: 'backend-failure' }),
          }),
          approvalGuardProbe: READY_PROBE,
          auditLog: createNoopAuditLog(),
        });
        grantViaChallenge(service, sessionA, 1);
        expect(await service.revoke('user-stop')).toMatchObject({
          ok: false,
          refusal: { reason: 'backend-failure' },
        });
        expect(service.getState()).toMatchObject({
          status: 'revoking',
          recoveryHint: 'restart-required',
        });
      },
    );
  });

  describe('handoff window text', () => {
    async function handoffTo(title: string, application = 'Browser') {
      const service = new DesktopGrantService({
        backend: createFakeGrantBackend({
          readActiveWindow: async () => ({
            ok: true,
            value: { title, application },
          }),
        }),
        approvalGuardProbe: READY_PROBE,
        auditLog: createNoopAuditLog(),
      });
      grantViaChallenge(service, sessionA, 1);
      const auth = await service.asGate().authorize(sessionA, 'input');
      if (auth.ok) auth.release();
      const started = await service.beginHandoff(sessionA, 1, DESKTOP_SOURCE);
      const target = service.getLocalHandoffTarget(DESKTOP_SOURCE);
      await service.revoke('user-stop');
      return { started, target };
    }

    it.each([
      ['an em dash', 'Sign in \u2014 Mozilla Firefox'],
      [
        'Arabic',
        '\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062f\u062e\u0648\u0644',
      ],
      ['CJK', '\u767b\u5f55 - \u6d4f\u89c8\u5668'],
      ['an astral character', 'Inbox \u{1F4E5}'],
    ])('accepts a title with %s', async (_name, title) => {
      const { started, target } = await handoffTo(title);
      expect(started.ok).toBe(true);
      expect(target).toEqual({
        ok: true,
        value: { title, application: 'Browser' },
      });
    });

    it.each([
      ['a C0 control', '\u0007'],
      ['a line feed', '\n'],
      ['DEL', '\u007f'],
      ['a C1 control', '\u0085'],
      ['a left-to-right mark', '\u200e'],
      ['a right-to-left mark', '\u200f'],
      ['an Arabic letter mark', '\u061c'],
      ['a bidi embedding', '\u202a'],
      ['a bidi override', '\u202e'],
      ['a bidi isolate', '\u2066'],
      ['a pop isolate', '\u2069'],
      ['a zero width space', '\u200b'],
      ['a zero width joiner', '\u200d'],
      ['a word joiner', '\u2060'],
      ['a BOM', '\ufeff'],
      ['a soft hyphen', '\u00ad'],
      ['a tag character', '\u{E0041}'],
      ['a private-use character', '\ue000'],
      ['an unassigned character', '\u0378'],
      ['a lone surrogate', '\ud800'],
      ['a line separator', '\u2028'],
      ['a combining grapheme joiner', '\u034f'],
      ['a Hangul choseong filler', '\u115f'],
      ['a Hangul filler', '\u3164'],
      ['a halfwidth Hangul filler', '\uffa0'],
      ['a Khmer inherent vowel', '\u17b4'],
      ['a blank braille pattern', '\u2800'],
    ])('refuses a title or an application with %s', async (_name, char) => {
      for (const { started } of [
        await handoffTo(`Sign${char}in`),
        await handoffTo('Sign in', `Brow${char}ser`),
      ]) {
        expect(started).toMatchObject({
          ok: false,
          refusal: { reason: 'backend-failure' },
        });
      }
    });

    it('cuts a title at 128 UTF-16 units without splitting a surrogate pair', async () => {
      const long = await handoffTo('\u00e9'.repeat(129));
      expect(long.target).toMatchObject({
        value: { title: '\u00e9'.repeat(128) },
      });
      const split = await handoffTo(`${'a'.repeat(127)}\u{1F4E5}`);
      expect(split.target).toMatchObject({ value: { title: 'a'.repeat(127) } });
    });
  });
});
