import type {
  BackendMonitor,
  CaptureRegionParams,
  CaptureResult,
  CaptureScreenParams,
  ClickParams,
  DesktopAuditOutcome,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopCapabilities,
  DesktopControlPort,
  DesktopErrorCode,
  DesktopGateGrant,
  DesktopGateRefusalReason,
  DesktopGrantGate,
  DesktopOperation,
  DesktopPlatform,
  DragParams,
  LogicalPoint,
  LogicalRect,
  MonitorInfo,
  MovePointerParams,
  PressKeysParams,
  Result,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import { isRectInside, monitorAt } from './coordinates';
import {
  checkOperationPreflight,
  executeCaptureResult,
  executeVoid,
  fetchCapabilities,
  readValidatedMonitors,
  resolveMonitorById,
} from './desktop-control-backend-ops';
import {
  abortedErrorCode,
  fail,
  parseCaptureRegionArgs,
  parseCaptureScreenArgs,
  parseClickArgs,
  parseDragArgs,
  parseMovePointerArgs,
  parsePressKeysArgs,
  parseScrollArgs,
  parseTypeTextArgs,
} from './desktop-control-validators';
import {
  boundedMapSet,
  validatePositiveTimeout,
} from './desktop-grant-helpers';
import {
  DEFAULT_UNREF_TIMERS,
  type DesktopTimerControl,
  deriveFallbackLabels,
  isRegisteredFrozenGate,
  writeAuditWithTimeout,
} from './desktop-grant-runtime';
import { DEFAULT_AUDIT_TIMEOUT_MS } from './desktop-grant.service';
import { normalizePlatform, sanitizeHostHolderLabel } from './messages';
import { deriveMonitorId } from './monitor-id';
import { getOperationClass } from './operations';

export interface DesktopControlServiceOptions {
  readonly auditLog: DesktopAuditWriter;
  readonly auditTimeoutMs?: number;
  readonly timers?: DesktopTimerControl;
  readonly onBackendFailure?: (operation: DesktopOperation) => unknown;
  readonly now?: () => number;
  readonly getSessionGeneration?: (
    session: SessionHandle,
  ) => number | undefined;
  readonly sessionGeneration?: number;
}

const HOST_SESSION_LABEL_PATTERN = /^(sess|unconsented)-[0-9a-f]{8,16}$/;
const HOST_AGENT_ID_PATTERN = /^agent-[0-9a-f]{8,16}$/;

const FORBIDDEN_PORT_KEYS = [
  'resumeFromHandoff',
  'cancelHandoff',
  'requestChallenge',
  'answerChallenge',
  'revoke',
  'beginHandoff',
  'getLocalHandoffTarget',
  'endSession',
] as const;

function isAcceptedGateFacade(gate: unknown): gate is DesktopGrantGate {
  if (!isRegisteredFrozenGate(gate)) {
    return false;
  }
  const obj = gate as unknown as Record<string, unknown>;
  for (const key of FORBIDDEN_PORT_KEYS) {
    if (key in obj) {
      return false;
    }
  }
  return true;
}

function outcomeForCode(code: DesktopErrorCode): DesktopAuditOutcome {
  if (code === 'revoked') return 'revoked';
  if (code === 'backend-failure' || code === 'guard-missing') return 'failed';
  return 'refused';
}

function sanitizeSessionLabel(raw: unknown, session: SessionHandle): string {
  if (typeof raw === 'string' && HOST_SESSION_LABEL_PATTERN.test(raw)) {
    return raw;
  }
  return deriveFallbackLabels(session).sessionLabel;
}

function sanitizeAgentId(raw: unknown, session: SessionHandle): string {
  if (typeof raw === 'string' && HOST_AGENT_ID_PATTERN.test(raw)) {
    return raw;
  }
  return deriveFallbackLabels(session).agentId;
}

/**
 * Host-neutral capability-checked and grant-gated facade over a `DesktopBackend`.
 * Accepts only sealed frozen `DesktopGrantGate` facades registered by
 * `DesktopGrantService.asGate()`, awaits durable `Promise<void>` audit
 * admission before any backend call (including `getCapabilities`), revalidates
 * after every await and argument parse, and never exposes backend or caller text.
 */
export class DesktopControlService implements DesktopControlPort {
  private readonly platform: DesktopPlatform;
  private readonly gate: DesktopGrantGate;
  private readonly auditLog: DesktopAuditWriter;
  private readonly auditTimeoutMs: number;
  private readonly timers: DesktopTimerControl;
  private readonly onBackendFailure?: (operation: DesktopOperation) => unknown;
  private readonly now: () => number;
  private readonly getSessionGeneration?: (
    session: SessionHandle,
  ) => number | undefined;
  private readonly fixedSessionGeneration?: number;
  private readonly knownGenerations = new Map<SessionHandle, number>();

  constructor(
    private readonly backend: DesktopBackend,
    platform: DesktopPlatform,
    gate: DesktopGrantGate,
    options: DesktopControlServiceOptions,
  ) {
    if (!isAcceptedGateFacade(gate)) {
      throw new Error('DesktopGrantGate is required.');
    }
    this.platform = normalizePlatform(platform);
    this.gate = gate;
    this.auditLog = options?.auditLog;
    this.auditTimeoutMs = validatePositiveTimeout(
      'auditTimeoutMs',
      options?.auditTimeoutMs ?? DEFAULT_AUDIT_TIMEOUT_MS,
    );
    this.timers = options?.timers ?? DEFAULT_UNREF_TIMERS;
    this.onBackendFailure = options?.onBackendFailure;
    this.now = options?.now ?? ((): number => Date.now());
    this.getSessionGeneration = options?.getSessionGeneration;
    this.fixedSessionGeneration = options?.sessionGeneration;
  }

  getCapabilities(signal?: AbortSignal): Promise<DesktopCapabilities> {
    return fetchCapabilities(this.backend, this.platform, signal);
  }

  listMonitors(
    session: SessionHandle,
  ): Promise<Result<readonly MonitorInfo[]>> {
    return this.runOperation(
      'listMonitors',
      session,
      () => ({ ok: true, value: undefined }),
      () => undefined,
      async (_auth, parsed) => ({ ok: true, value: parsed }),
      async (signal, auth) => {
        const monitorsResult = await readValidatedMonitors(
          this.backend,
          session,
          'listMonitors',
          signal,
          this.notifyFailureBound,
        );
        if (!monitorsResult.ok) return monitorsResult;
        const postError = this.revalidateGrant(auth);
        if (postError) return fail(postError, 'listMonitors');

        const infos: MonitorInfo[] = monitorsResult.value.map((monitor) => ({
          id: deriveMonitorId(monitor.nativeId),
          isPrimary: monitor.isPrimary,
          bounds: { ...monitor.bounds },
          physicalSize: { ...monitor.physicalSize },
          scaleFactor: monitor.scaleFactor,
        }));
        return { ok: true, value: infos };
      },
    );
  }

  captureScreen(
    session: SessionHandle,
    params: CaptureScreenParams,
  ): Promise<Result<CaptureResult>> {
    return this.runOperation<
      string,
      { readonly monitorId: string; readonly monitor: BackendMonitor },
      CaptureResult
    >(
      'captureScreen',
      session,
      () => parseCaptureScreenArgs(params),
      () => undefined,
      async (auth, monitorId) => {
        const monitorsResult = await readValidatedMonitors(
          this.backend,
          session,
          'captureScreen',
          auth.signal,
          this.notifyFailureBound,
        );
        if (!monitorsResult.ok) {
          return { ok: false, error: monitorsResult.error };
        }
        const invalid = this.revalidateGrant(auth);
        if (invalid) return fail(invalid, 'captureScreen');

        const monitor = resolveMonitorById(monitorsResult.value, monitorId);
        if (!monitor) return fail('monitor-not-found', 'captureScreen');
        return { ok: true, value: { monitorId, monitor } };
      },
      async (signal, auth, prepared) =>
        executeCaptureResult(
          'captureScreen',
          prepared.monitorId,
          prepared.monitor,
          signal,
          auth,
          true,
          (grant) => this.revalidateGrant(grant),
          this.notifyFailureBound,
          () => this.backend.captureScreen(session, prepared.monitor, signal),
        ),
    );
  }

  captureRegion(
    session: SessionHandle,
    params: CaptureRegionParams,
  ): Promise<Result<CaptureResult>> {
    return this.runOperation<
      { readonly monitorId: string; readonly region: LogicalRect },
      {
        readonly monitorId: string;
        readonly region: LogicalRect;
        readonly monitor: BackendMonitor;
      },
      CaptureResult
    >(
      'captureRegion',
      session,
      () => parseCaptureRegionArgs(params),
      (parsed) => [parsed.monitorId],
      async (auth, parsed) => {
        const monitorsResult = await readValidatedMonitors(
          this.backend,
          session,
          'captureRegion',
          auth.signal,
          this.notifyFailureBound,
        );
        if (!monitorsResult.ok) {
          return { ok: false, error: monitorsResult.error };
        }
        const invalid = this.revalidateGrant(auth, [parsed.monitorId]);
        if (invalid) return fail(invalid, 'captureRegion');

        const monitor = resolveMonitorById(
          monitorsResult.value,
          parsed.monitorId,
        );
        if (!monitor) return fail('monitor-not-found', 'captureRegion');
        if (!isRectInside(monitor.bounds, parsed.region, monitor.scaleFactor)) {
          return fail('out-of-bounds', 'captureRegion');
        }
        return {
          ok: true,
          value: {
            monitorId: parsed.monitorId,
            region: parsed.region,
            monitor,
          },
        };
      },
      async (signal, auth, prepared) =>
        executeCaptureResult(
          'captureRegion',
          prepared.monitorId,
          prepared.monitor,
          signal,
          auth,
          false,
          (grant) => this.revalidateGrant(grant),
          this.notifyFailureBound,
          () =>
            this.backend.captureRegion(
              session,
              prepared.monitor,
              prepared.region,
              signal,
            ),
        ),
    );
  }

  movePointer(
    session: SessionHandle,
    params: MovePointerParams,
  ): Promise<Result<void>> {
    return this.runOperation<
      LogicalPoint,
      {
        readonly point: LogicalPoint;
        readonly targetMonitorId: string;
        readonly monitors: readonly BackendMonitor[];
      },
      void
    >(
      'movePointer',
      session,
      () => parseMovePointerArgs(params),
      () => undefined,
      async (auth, point) => {
        const monitorsResult = await readValidatedMonitors(
          this.backend,
          session,
          'movePointer',
          auth.signal,
          this.notifyFailureBound,
        );
        if (!monitorsResult.ok) {
          return { ok: false, error: monitorsResult.error };
        }
        const target = monitorAt(monitorsResult.value, point);
        if (!target) {
          const invalid = this.revalidateGrant(auth);
          return invalid
            ? fail(invalid, 'movePointer')
            : fail('out-of-bounds', 'movePointer');
        }
        const targetMonitorId = deriveMonitorId(target.nativeId);
        const invalid = this.revalidateGrant(auth, [targetMonitorId]);
        if (invalid) return fail(invalid, 'movePointer');
        return {
          ok: true,
          value: { point, targetMonitorId, monitors: monitorsResult.value },
        };
      },
      async (signal, auth, prepared) => {
        const res = await executeVoid(
          'movePointer',
          signal,
          this.notifyFailureBound,
          () =>
            this.backend.movePointer(
              session,
              { point: prepared.point },
              prepared.monitors,
              signal,
            ),
        );
        if (res.ok) {
          const postError = this.revalidateGrant(auth);
          if (postError) return fail(postError, 'movePointer');
          auth.confirmPointerTarget?.(prepared.targetMonitorId);
        }
        return res;
      },
    );
  }

  click(session: SessionHandle, params: ClickParams): Promise<Result<void>> {
    return this.runOperation(
      'click',
      session,
      () => parseClickArgs(params),
      () => undefined,
      async (_auth, parsed) => ({ ok: true, value: parsed }),
      async (signal, _auth, parsed) =>
        executeVoid('click', signal, this.notifyFailureBound, () =>
          this.backend.click(session, parsed, signal),
        ),
    );
  }

  scroll(session: SessionHandle, params: ScrollParams): Promise<Result<void>> {
    return this.runOperation(
      'scroll',
      session,
      () => parseScrollArgs(params),
      () => undefined,
      async (_auth, parsed) => ({ ok: true, value: parsed }),
      async (signal, _auth, parsed) =>
        executeVoid('scroll', signal, this.notifyFailureBound, () =>
          this.backend.scroll(session, parsed, signal),
        ),
    );
  }

  drag(session: SessionHandle, params: DragParams): Promise<Result<void>> {
    return this.runOperation<
      DragParams,
      {
        readonly params: DragParams;
        readonly lastTargetMonitorId: string;
        readonly monitors: readonly BackendMonitor[];
      },
      void
    >(
      'drag',
      session,
      () => parseDragArgs(params),
      () => undefined,
      async (auth, parsed) => {
        const monitorsResult = await readValidatedMonitors(
          this.backend,
          session,
          'drag',
          auth.signal,
          this.notifyFailureBound,
        );
        if (!monitorsResult.ok) {
          return { ok: false, error: monitorsResult.error };
        }

        const targetMonitorIds: string[] = [];
        for (const point of parsed.path) {
          const mon = monitorAt(monitorsResult.value, point);
          if (!mon) {
            const invalid = this.revalidateGrant(auth);
            return invalid
              ? fail(invalid, 'drag')
              : fail('out-of-bounds', 'drag');
          }
          targetMonitorIds.push(deriveMonitorId(mon.nativeId));
        }

        const invalid = this.revalidateGrant(auth, targetMonitorIds);
        if (invalid) return fail(invalid, 'drag');
        return {
          ok: true,
          value: {
            params: parsed,
            lastTargetMonitorId: targetMonitorIds[targetMonitorIds.length - 1],
            monitors: monitorsResult.value,
          },
        };
      },
      async (signal, auth, prepared) => {
        const res = await executeVoid(
          'drag',
          signal,
          this.notifyFailureBound,
          () =>
            this.backend.drag(
              session,
              prepared.params,
              prepared.monitors,
              signal,
            ),
        );
        if (res.ok) {
          const postError = this.revalidateGrant(auth);
          if (postError) return fail(postError, 'drag');
          auth.confirmPointerTarget?.(prepared.lastTargetMonitorId);
        }
        return res;
      },
    );
  }

  pressKeys(
    session: SessionHandle,
    params: PressKeysParams,
  ): Promise<Result<void>> {
    return this.runOperation(
      'pressKeys',
      session,
      () => parsePressKeysArgs(params),
      () => undefined,
      async (_auth, parsed) => ({ ok: true, value: parsed }),
      async (signal, _auth, parsed) =>
        executeVoid('pressKeys', signal, this.notifyFailureBound, () =>
          this.backend.pressKeys(session, parsed, signal),
        ),
    );
  }

  typeText(
    session: SessionHandle,
    params: TypeTextParams,
  ): Promise<Result<void>> {
    return this.runOperation(
      'typeText',
      session,
      () => parseTypeTextArgs(params),
      () => undefined,
      async (_auth, parsed) => ({ ok: true, value: parsed }),
      async (signal, _auth, parsed) =>
        executeVoid('typeText', signal, this.notifyFailureBound, () =>
          this.backend.typeText(session, parsed, signal),
        ),
    );
  }

  private async runOperation<TParsed, TPrepared, TResult>(
    operation: DesktopOperation,
    session: SessionHandle,
    parse: () => Result<TParsed>,
    getInitialTargetMonitors: (
      parsed: TParsed,
    ) => readonly string[] | undefined,
    prepare: (
      auth: DesktopGateGrant,
      parsed: TParsed,
    ) => Promise<Result<TPrepared>>,
    execute: (
      signal: AbortSignal,
      auth: DesktopGateGrant,
      prepared: TPrepared,
    ) => Promise<Result<TResult>>,
  ): Promise<Result<TResult>> {
    try {
      if (!this.auditLog || typeof this.auditLog.append !== 'function') {
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }
    } catch {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }

    const opClass = getOperationClass(operation);
    const sessionGeneration = this.resolveSessionGeneration(session);
    let auth: DesktopGateGrant | undefined;

    try {
      let gateDecision;
      try {
        gateDecision = await this.gate.authorize(
          session,
          opClass,
          undefined,
          operation,
          undefined,
          sessionGeneration,
        );
      } catch {
        const fallback = deriveFallbackLabels(session);
        await this.writeAudit(
          fallback.sessionLabel,
          fallback.agentId,
          operation,
          'failed',
        );
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }

      if (!gateDecision.ok) {
        return await this.failWithAudit(
          gateDecision.reason,
          operation,
          sanitizeSessionLabel(gateDecision.sessionLabel, session),
          sanitizeAgentId(gateDecision.agentId, session),
          outcomeForCode(gateDecision.reason),
          sanitizeHostHolderLabel(gateDecision.holderLabel),
        );
      }
      auth = gateDecision;
      if (
        !this.getSessionGeneration &&
        this.fixedSessionGeneration === undefined &&
        typeof auth.sessionGeneration === 'number'
      ) {
        boundedMapSet(this.knownGenerations, session, auth.sessionGeneration);
      }

      const sessionLabel = sanitizeSessionLabel(auth.sessionLabel, session);
      const agentId = sanitizeAgentId(auth.agentId, session);

      const postGate = this.revalidateGrant(auth);
      if (postGate) {
        return await this.failWithAudit(
          postGate,
          operation,
          sessionLabel,
          agentId,
          outcomeForCode(postGate),
        );
      }

      // Durable admission MUST complete BEFORE any backend call (including getCapabilities).
      if (
        !(await this.writeAudit(sessionLabel, agentId, operation, 'allowed'))
      ) {
        this.notifyFailure(operation);
        return fail('backend-failure', operation);
      }

      const postAudit = this.revalidateGrant(auth);
      if (postAudit) {
        return fail(postAudit, operation);
      }

      const preflightError = await checkOperationPreflight(
        this.backend,
        this.platform,
        operation,
        session,
        auth,
      );
      const postPreflight = this.revalidateGrant(auth);
      if (postPreflight) {
        return fail(postPreflight, operation);
      }
      if (preflightError) {
        return { ok: false, error: preflightError };
      }

      const parsed = parse();
      const targetMonitorIds = parsed.ok
        ? getInitialTargetMonitors(parsed.value)
        : undefined;
      const postParse = this.revalidateGrant(auth, targetMonitorIds);
      if (postParse) {
        return fail(postParse, operation);
      }
      if (!parsed.ok) {
        return parsed;
      }

      const prepRes = await prepare(auth, parsed.value);
      const postPrep = this.revalidateGrant(auth);
      if (postPrep) {
        return fail(postPrep, operation);
      }
      if (!prepRes.ok) {
        return prepRes;
      }

      return await execute(auth.signal, auth, prepRes.value);
    } finally {
      auth?.release();
    }
  }

  private resolveSessionGeneration(session: SessionHandle): number | undefined {
    if (this.getSessionGeneration) {
      try {
        const gen = this.getSessionGeneration(session);
        return typeof gen === 'number' && Number.isSafeInteger(gen) && gen >= 0
          ? gen
          : -1;
      } catch {
        return -1;
      }
    }
    if (this.fixedSessionGeneration !== undefined) {
      return this.fixedSessionGeneration;
    }
    return this.knownGenerations.get(session);
  }

  private revalidateGrant(
    auth: DesktopGateGrant,
    targetMonitorIds?: readonly string[],
  ): DesktopGateRefusalReason | undefined {
    if (auth.signal.aborted) {
      return abortedErrorCode(auth.signal);
    }
    const r = auth.revalidate?.();
    if (r !== undefined) {
      return r;
    }
    if (auth.idleExpiresAt !== undefined && this.now() >= auth.idleExpiresAt) {
      return 'expired';
    }
    if (
      targetMonitorIds &&
      targetMonitorIds.length > 0 &&
      auth.verifyTargetMonitors
    ) {
      const monErr = auth.verifyTargetMonitors(targetMonitorIds);
      if (monErr !== undefined) {
        return monErr;
      }
    }
    return undefined;
  }

  private writeAudit(
    sessionLabel: string,
    agentId: string,
    operation: DesktopOperation,
    outcome: DesktopAuditOutcome,
  ): Promise<boolean> {
    return writeAuditWithTimeout(
      this.auditLog,
      { sessionLabel, agentId, operation, outcome },
      this.auditTimeoutMs,
      this.timers,
    );
  }

  private async failWithAudit<T>(
    code: DesktopErrorCode,
    operation: DesktopOperation,
    sessionLabel: string,
    agentId: string,
    outcome: DesktopAuditOutcome,
    holderLabel?: string,
  ): Promise<Result<T>> {
    if (!(await this.writeAudit(sessionLabel, agentId, operation, outcome))) {
      this.notifyFailure(operation);
      return fail('backend-failure', operation);
    }
    return fail(code, operation, holderLabel);
  }

  private readonly notifyFailureBound = (operation: DesktopOperation): void => {
    this.notifyFailure(operation);
  };

  private notifyFailure(operation: DesktopOperation): void {
    const observe = this.onBackendFailure;
    if (!observe) return;
    try {
      // degradation-audit: optional-capability - the failure observer is best
      // effort and its own failure must never change the port answer.
      void Promise.resolve(observe(operation)).catch(() => undefined);
    } catch {
      // Never let an observer/logger failure escape the port.
    }
  }
}
