/**
 * Electron Desktop Control Adapter
 *
 * Builds the grant arbiter and the operation service of desktop control. Every
 * platform uses `NullDesktopBackend` (all nine operations report `no-backend`
 * with a fixed, platform-named reason). P3 plugs platform-specific backends
 * (starting with Wayland on Linux). Imports nothing from `electron`.
 *
 * Nothing here asks the user for consent, so the arbiter never opens a
 * challenge, stays idle, and its gate refuses each operation that a backend
 * supports with `consent-required`.
 */

import type {
  DesktopAuditWriter,
  DesktopBackend,
  DesktopControlPort,
  DesktopGrantState,
  DesktopGrantStatus,
  DesktopOperation,
  DesktopPlatform,
} from '@ptah-extension/desktop-control-contracts';
import {
  CapabilityFirstDesktopPort,
  DesktopControlService,
  DesktopGrantService,
  NullDesktopBackend,
  normalizePlatform,
} from '@ptah-extension/desktop-control';
import type {
  DesktopApprovalGuard,
  DesktopApprovalRefusalReason,
  Logger,
} from '@ptah-extension/vscode-core';

export interface ElectronDesktopControlOptions {
  readonly platform?: NodeJS.Platform | DesktopPlatform | string;
  readonly logger: Pick<Logger, 'warn'>;
  readonly backend?: DesktopBackend;
  readonly approvalGuard: Pick<
    DesktopApprovalGuard,
    'isReady' | 'bindGrantActivity' | 'onRefused' | 'notifyGrantEnded'
  >;
  readonly auditLog: DesktopAuditWriter;
}

export interface ElectronDesktopControl {
  readonly port: DesktopControlPort;
  /** Read-only state of the grant arbiter. */
  readonly getState: () => DesktopGrantState;
}

/**
 * Maps a Node `process.platform` value into the closed `DesktopPlatform` union.
 */
export function mapDesktopPlatform(platform: string): DesktopPlatform {
  if (platform === 'linux' || platform === 'win32' || platform === 'darwin') {
    return normalizePlatform(platform);
  }
  return 'other';
}

/**
 * True while approvals are refused: a grant, a consent request (`challenge`)
 * or a user handoff is active (task criterion 10). Only `idle` lets them
 * through, so a status added later is refused too. The future consent-answer
 * path must be exempt from the approval guard, or a challenge could never be
 * answered.
 */
export function refusesApprovals(status: DesktopGrantStatus): boolean {
  return status !== 'idle';
}

/**
 * Why approvals are refused. When desktop control did not stop cleanly, Stop
 * cannot end the refusal, so the user is told to restart Ptah instead.
 */
export function approvalRefusalReason(
  state: Pick<DesktopGrantState, 'recoveryHint'>,
): DesktopApprovalRefusalReason {
  return state.recoveryHint === 'restart-required'
    ? 'restart-required'
    : 'grant-active';
}

/**
 * Tells the approval guard when a refusing state changes to one that does not
 * (the grant, consent request or handoff ended), so held work starts again.
 * Returns the unsubscribe function.
 */
export function notifyApprovalGuardOnGrantEnd(
  grant: Pick<DesktopGrantService, 'onStateChange'>,
  guard: Pick<DesktopApprovalGuard, 'notifyGrantEnded'>,
): () => void {
  let refusing = false;
  return grant.onStateChange((state) => {
    const refuses = refusesApprovals(state.status);
    const ended = refusing && !refuses;
    refusing = refuses;
    if (ended) guard.notifyGrantEnded();
  });
}

function selectDesktopBackend(_platform: DesktopPlatform): DesktopBackend {
  // No live capture or input backend exists on any platform before P3.
  return new NullDesktopBackend();
}

export function createElectronDesktopControl(
  options: ElectronDesktopControlOptions,
): ElectronDesktopControl {
  const { logger, approvalGuard, auditLog } = options;
  const platform = mapDesktopPlatform(options.platform ?? process.platform);
  const backend = options.backend ?? selectDesktopBackend(platform);

  const grant = new DesktopGrantService({
    backend,
    auditLog,
    approvalGuardProbe: approvalGuard,
  });
  const service = new DesktopControlService(backend, platform, grant.asGate(), {
    auditLog,
    getSessionGeneration: (session) => grant.getSessionGeneration(session),
    onBackendFailure: (operation: DesktopOperation): unknown =>
      logger.warn('[ElectronDesktopControl] Desktop backend operation failed', {
        operation,
      }),
  });

  approvalGuard.bindGrantActivity(
    () => refusesApprovals(grant.getState().status),
    () => approvalRefusalReason(grant.getState()),
  );
  approvalGuard.onRefused((kind) => grant.noteWaitingApproval(kind));
  notifyApprovalGuardOnGrantEnd(grant, approvalGuard);

  return {
    port: new CapabilityFirstDesktopPort(service),
    getState: () => grant.getState(),
  };
}
