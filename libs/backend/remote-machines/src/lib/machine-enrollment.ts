import { randomUUID } from 'node:crypto';
import {
  MachinePairingSelectionSchema,
  type MachinePairingSelection,
  type MachineSecuritySettings,
} from '@ptah-extension/shared';
import {
  normalizePairingCode,
  WorkerClientError,
  WORKER_METHOD_SCHEMAS,
  type WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import type { MachineSecurityStore } from './machine-security-store';
import type { MachineTokenStore } from './machine-token-store';
import type { PinnedSshInvocation } from './ssh-host-trust';
import {
  runSshWorkerCommand,
  SshWorkerCommandError,
} from './ssh-worker-commands';

export const MACHINE_PAIRING_TTL_SECONDS = 600;
const REVOKE_TIMEOUT_MS = 5000;
const WORKSPACE_ID = /^ws_[0-9a-f]{12}$/;

type ExchangeResult = WorkerMethodResult<'pair.exchange'> & {
  workerMachineId: string;
};

export type FinalizeMachineEnrollment = (
  paired: ExchangeResult,
  revokeSelf: () => Promise<void>,
) => Promise<void>;

export interface MachineEnrollmentRequest {
  machineId: string;
  expectedWorkerMachineId?: string;
  selection: MachinePairingSelection;
  effective: Readonly<
    Pick<MachineSecuritySettings, 'tokenStorage' | 'workspaceScope'>
  >;
  acknowledgePlaintext?: boolean;
  method: { kind: 'manual'; code: string } | { kind: 'ssh' };
  operator?: PinnedSshInvocation;
  /** Binds the draft, endpoints, requirements and All inventory ID to the current revision. */
  isCurrent(): boolean;
  exchange(
    code: string,
    finalize: FinalizeMachineEnrollment,
  ): Promise<ExchangeResult>;
  /**
   * Prepare legacy registry metadata under the service's write serialization.
   * On rejection the registry must be unchanged. On success return its rollback.
   */
  writeWorkerIdentity(workerMachineId: string): Promise<() => Promise<void>>;
}

type NoIssuance = {
  status:
    | 'busy'
    | 'stale'
    | 'cleanup-pending'
    | 'invalid-selection'
    | 'operator-unavailable'
    | 'trust-required'
    | 'worker-unreachable'
    | 'incompatible-worker'
    | 'code-rejected'
    | 'storage-blocked'
    | 'acknowledgment-required';
};

type Compensation = {
  remoteRevocation: {
    status: 'revoked' | 'cleanup-failed';
    tokenId: string;
  };
  localCleanup: 'not-needed' | 'removed' | 'failed';
};

type FinalizationFailure =
  | {
      status: 'rejected-grant';
      reason: 'worker-mismatch' | 'workspace-mismatch';
      expectedWorkspaceIds: string[];
      grantedWorkspaceIds: string[];
    }
  | { status: 'inventory-changed' | 'commit-failed' | 'stale' };

export type MachineEnrollmentOutcome =
  | NoIssuance
  | { status: 'inventory-changed' }
  | {
      status: 'paired';
      workerMachineId: string;
      slotId: string;
      workspaceIds: string[];
    }
  | (FinalizationFailure & { compensation: Compensation })
  | {
      status: 'exchange-unknown';
      compensation: {
        remoteRevocation: { status: 'unknown' };
        localCleanup: 'not-needed';
      };
    };

function exchangeUnknown(): MachineEnrollmentOutcome {
  return {
    status: 'exchange-unknown',
    compensation: {
      remoteRevocation: { status: 'unknown' },
      localCleanup: 'not-needed',
    },
  };
}

function exactSet(expected: string[], actual: string[]): boolean {
  const ids = new Set(actual);
  return (
    ids.size === actual.length &&
    ids.size === expected.length &&
    expected.every((id) => ids.has(id))
  );
}

async function revokeWithDeadline(revokeSelf: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      revokeSelf(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Self-revoke timed out')),
          REVOKE_TIMEOUT_MS,
        );
      }),
    ]);
    return 'revoked' as const;
  } catch {
    return 'cleanup-failed' as const;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function operatorFailure(error: unknown): NoIssuance {
  if (error instanceof SshWorkerCommandError) {
    if (error.code === 'trust-required') return { status: 'trust-required' };
    if (error.code === 'operator-unavailable')
      return { status: 'operator-unavailable' };
    if (error.code === 'version-mismatch' || error.code === 'invalid-output') {
      return { status: 'incompatible-worker' };
    }
  }
  return { status: 'worker-unreachable' };
}

class StaleEnrollment extends Error {}

export class MachineEnrollment {
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly tokens: Pick<
      MachineTokenStore,
      'preflight' | 'stage' | 'deletePending'
    >,
    private readonly security: Pick<
      MachineSecurityStore,
      'read' | 'update' | 'commitCredential'
    >,
    private readonly runWorkerCommand = runSshWorkerCommand,
  ) {}

  async enroll(
    request: MachineEnrollmentRequest,
  ): Promise<MachineEnrollmentOutcome> {
    if (this.inFlight.has(request.machineId)) return { status: 'busy' };
    this.inFlight.add(request.machineId);
    try {
      return await this.enrollLocked(request);
    } finally {
      this.inFlight.delete(request.machineId);
    }
  }

  private async enrollLocked(
    request: MachineEnrollmentRequest,
  ): Promise<MachineEnrollmentOutcome> {
    const parsed = MachinePairingSelectionSchema.safeParse(request.selection);
    if (!parsed.success) return { status: 'invalid-selection' };
    const selection = parsed.data;
    if (
      selection.mode === 'all' &&
      request.effective.workspaceScope !== 'all-allowed'
    ) {
      return { status: 'invalid-selection' };
    }
    if (!request.isCurrent()) return { status: 'stale' };

    try {
      const record = await this.security.read(request.machineId);
      if (!record) return { status: 'stale' };
      if (record.pendingCleanup || record.credential?.pending) {
        return { status: 'cleanup-pending' };
      }
    } catch {
      return { status: 'storage-blocked' };
    }
    if (!request.isCurrent()) return { status: 'stale' };

    const policy = request.effective.tokenStorage;
    const acknowledge = request.acknowledgePlaintext === true;
    const storageBlock = () => {
      const { status } = this.tokens.preflight(policy);
      if (status === 'blocked') return { status: 'storage-blocked' } as const;
      if (status === 'acknowledgment-required' && !acknowledge) {
        return { status } as const;
      }
      return undefined;
    };

    const blocked = storageBlock();
    if (blocked) return blocked;
    const { method, operator } = request;
    if (!operator && (method.kind === 'ssh' || selection.mode === 'all')) {
      return { status: 'operator-unavailable' };
    }
    let code: string | null;
    try {
      if (method.kind === 'ssh' && operator) {
        const result = await this.runWorkerCommand(operator, 'pair', {
          workspaces: [...selection.workspaceIds],
          ttlSeconds: MACHINE_PAIRING_TTL_SECONDS,
        });
        const pairing =
          WORKER_METHOD_SCHEMAS['admin.pairing.open'].result.safeParse(result);
        if (!pairing.success) return { status: 'incompatible-worker' };
        code = normalizePairingCode(pairing.data.code);
      } else {
        code =
          method.kind === 'manual' ? normalizePairingCode(method.code) : null;
      }
      if (!request.isCurrent()) return { status: 'stale' };
      if (!code) return { status: 'code-rejected' };
      if (
        selection.mode === 'all' &&
        !(await this.allStillMatches(operator, selection))
      ) {
        return { status: 'inventory-changed' };
      }
    } catch (error) {
      return operatorFailure(error);
    }
    if (!request.isCurrent()) return { status: 'stale' };
    const exchangeBlocked = storageBlock();
    if (exchangeBlocked) return exchangeBlocked;

    let outcome: MachineEnrollmentOutcome | undefined;
    try {
      await request.exchange(code, async (paired, revokeSelf) => {
        outcome = await this.finalize(
          request,
          selection,
          policy,
          acknowledge,
          paired,
          revokeSelf,
        );
        if (outcome.status !== 'paired')
          throw new Error('Machine enrollment was rejected');
      });
    } catch (error) {
      if (outcome) return outcome;
      if (
        error instanceof WorkerClientError &&
        error.code === 'PAIRING_REJECTED'
      ) {
        return { status: 'code-rejected' };
      }
    }
    return outcome ?? exchangeUnknown();
  }

  private async allStillMatches(
    operator: PinnedSshInvocation | undefined,
    selection: MachinePairingSelection,
  ): Promise<boolean> {
    if (!operator) return false;
    const workspaces = await this.runWorkerCommand(operator, 'workspace-list');
    return exactSet(
      selection.workspaceIds,
      workspaces.map(({ workspaceId }) => workspaceId),
    );
  }

  private async finalize(
    request: MachineEnrollmentRequest,
    selection: MachinePairingSelection,
    policy: MachineSecuritySettings['tokenStorage'],
    acknowledge: boolean,
    paired: ExchangeResult,
    revokeSelf: () => Promise<void>,
  ): Promise<MachineEnrollmentOutcome> {
    const { machineId } = request;
    const slotId = randomUUID();
    let failure: FinalizationFailure = { status: 'commit-failed' };
    let journaled = false;
    let stageAttempted = false;
    let undoIdentity: (() => Promise<void>) | undefined;

    try {
      if (!request.isCurrent()) throw new StaleEnrollment();
      const workerMatches =
        paired.grant.machineId === paired.workerMachineId &&
        (request.expectedWorkerMachineId === undefined ||
          request.expectedWorkerMachineId === paired.workerMachineId);
      if (
        !workerMatches ||
        !exactSet(selection.workspaceIds, paired.grant.workspaceIds)
      ) {
        failure = {
          status: 'rejected-grant',
          reason: workerMatches ? 'workspace-mismatch' : 'worker-mismatch',
          expectedWorkspaceIds: selection.workspaceIds,
          grantedWorkspaceIds: [
            ...new Set(
              paired.grant.workspaceIds.filter((id) => WORKSPACE_ID.test(id)),
            ),
          ],
        };
      } else if (
        selection.mode === 'all' &&
        !(await this.allStillMatches(request.operator, selection).catch(() => {
          // degradation-audit: reported - Failed inventory verification returns inventory-changed and the grant compensation outcome.
          return false;
        }))
      ) {
        failure = { status: 'inventory-changed' };
      } else {
        await this.security.update(machineId, (record) => {
          if (
            !record ||
            record.pendingCleanup ||
            record.credential?.pending ||
            !request.isCurrent()
          ) {
            throw new StaleEnrollment();
          }
          return {
            ...record,
            credential: {
              ...record.credential,
              pending: { slot: slotId, issuedId: paired.tokenId },
            },
          };
        });
        journaled = true;
        if (!request.isCurrent()) throw new StaleEnrollment();
        stageAttempted = true;
        await this.tokens.stage(
          machineId,
          slotId,
          paired.token,
          policy,
          acknowledge,
        );
        if (!request.isCurrent()) throw new StaleEnrollment();
        undoIdentity = await request.writeWorkerIdentity(
          paired.workerMachineId,
        );
        if (!request.isCurrent()) throw new StaleEnrollment();
        await this.security.commitCredential(machineId, slotId);
        return {
          status: 'paired',
          workerMachineId: paired.workerMachineId,
          slotId,
          workspaceIds: selection.workspaceIds,
        };
      }
    } catch (error) {
      if (error instanceof StaleEnrollment) failure = { status: 'stale' };
    }

    const [remote, localCleanup] = await Promise.all([
      revokeWithDeadline(revokeSelf),
      this.cleanLocal(
        machineId,
        slotId,
        journaled,
        stageAttempted,
        undoIdentity,
      ),
    ]);
    return {
      ...failure,
      compensation: {
        remoteRevocation: { status: remote, tokenId: paired.tokenId },
        localCleanup,
      },
    };
  }

  private async cleanLocal(
    machineId: string,
    slotId: string,
    journaled: boolean,
    stageAttempted: boolean,
    undoIdentity: (() => Promise<void>) | undefined,
  ): Promise<Compensation['localCleanup']> {
    if (!journaled) return 'not-needed';
    const cleanup = await Promise.allSettled([
      Promise.resolve().then(() =>
        stageAttempted
          ? this.tokens.deletePending(machineId, slotId)
          : undefined,
      ),
      Promise.resolve().then(() => undoIdentity?.()),
    ]);
    if (cleanup.some(({ status }) => status === 'rejected')) return 'failed';
    try {
      await this.security.update(machineId, (record) => {
        if (record?.credential?.pending?.slot !== slotId) return record;
        const { committedSlot, remoteRevocation } = record.credential;
        return {
          ...record,
          credential:
            committedSlot || remoteRevocation
              ? { committedSlot, remoteRevocation }
              : undefined,
        };
      });
      return 'removed';
    } catch {
      // degradation-audit: reported - The outcome includes failed local cleanup and the pending credential journal stays on disk.
      return 'failed';
    }
  }
}
