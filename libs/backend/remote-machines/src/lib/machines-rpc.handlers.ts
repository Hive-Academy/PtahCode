import { inject, injectable } from 'tsyringe';
import {
  TOKENS,
  RpcUserError,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  MACHINES_RPC_METHOD_NAMES,
  MACHINES_RPC_PARAMS_SCHEMAS,
  MachineDraftSchema,
  MachinesDraftSaveResultSchema,
  MachinesHostKeyConfirmResultSchema,
  MachinesHostKeyObserveResultSchema,
  MachinesInventoryResultSchema,
  MachinesProfileApplyResultSchema,
  MachinesProfilePairResultSchema,
  MachinesProfileRemoveResultSchema,
  MachinesStoragePreflightResultSchema,
  MachinesTunnelCleanupResultSchema,
  MachinesTunnelInstallResultSchema,
  type MachinesHostKeyObserveResult,
  type MachinesProfilePairResult,
  type MachinesTunnelCleanupResult,
  type MachinesRpcMethodName,
} from '@ptah-extension/shared';
import { WorkerClientError } from '@ptah-extension/worker-protocol';
import { unavailableChat } from './chat-ipc';
import { SshHostTrustError } from './ssh-host-trust';
import type { TunnelKeyCleanup } from './ssh-tunnel-key';
import { SshWorkerCommandError } from './ssh-worker-commands';
import { MachineServiceError, MachinesService } from './machines-service';

const USER_TEXT = {
  MACHINE_VERSION_MISMATCH: 'The worker version is incompatible.',
  MACHINE_NOT_FOUND_OR_FORBIDDEN:
    'The machine or session was not found or access is denied.',
  MACHINE_PAIRING_REJECTED: 'The worker rejected pairing.',
  MACHINE_RE_PAIR_REQUIRED: 'Pair the machine again to restore its credential.',
  MACHINE_TRUST_REQUIRED: 'Verify the SSH host key before retrying.',
  SESSION_DRIVEN_ELSEWHERE: 'This session is driven elsewhere.',
  SESSION_DRIVER_LOCK_UNAVAILABLE: 'The session driver lock is unavailable.',
  MACHINE_UNREACHABLE: 'The machine is unreachable.',
  MACHINE_TRANSCRIPT_UNAVAILABLE:
    'The session transcript could not be read on the machine. Open the session again, or check the Ptah log on the machine.',
} as const;
type MachineCode = keyof typeof USER_TEXT;
function userError(code: MachineCode): RpcUserError {
  return new RpcUserError(USER_TEXT[code], code);
}
export function mapMachineError(error: unknown): Error {
  if (
    error instanceof RpcUserError &&
    Object.hasOwn(USER_TEXT, error.errorCode)
  )
    return userError(error.errorCode as MachineCode);
  if (error instanceof SshHostTrustError)
    return userError('MACHINE_UNREACHABLE');
  if (error instanceof MachineServiceError) return userError(error.code);
  if (error instanceof SshWorkerCommandError && error.code === 'trust-required')
    return userError('MACHINE_TRUST_REQUIRED');
  if (error instanceof SshWorkerCommandError)
    return userError(
      error.code === 'version-mismatch' || error.code === 'invalid-output'
        ? 'MACHINE_VERSION_MISMATCH'
        : 'MACHINE_UNREACHABLE',
    );
  if (error instanceof WorkerClientError) {
    const code: MachineCode =
      error.code === 'VERSION_MISMATCH'
        ? 'MACHINE_VERSION_MISMATCH'
        : error.code === 'NOT_FOUND_OR_FORBIDDEN'
          ? 'MACHINE_NOT_FOUND_OR_FORBIDDEN'
          : error.code === 'PAIRING_REJECTED'
            ? 'MACHINE_PAIRING_REJECTED'
            : error.code === 'SESSION_DRIVEN_ELSEWHERE'
              ? 'SESSION_DRIVEN_ELSEWHERE'
              : error.code === 'DRIVER_LOCK_UNAVAILABLE'
                ? 'SESSION_DRIVER_LOCK_UNAVAILABLE'
                : error.code === 'TRANSCRIPT_UNAVAILABLE'
                  ? 'MACHINE_TRANSCRIPT_UNAVAILABLE'
                  : 'MACHINE_UNREACHABLE';
    return userError(code);
  }
  // Unclassified failures may contain a credential, a pairing code or raw SSH diagnostics.
  console.error('Unexpected machines RPC error.');
  return userError('MACHINE_UNREACHABLE');
}

function pairingFailure(
  error: unknown,
): Exclude<MachinesProfilePairResult, { status: 'paired' }> {
  if (error instanceof SshHostTrustError)
    return { status: error.reason === 'stale' ? 'stale' : 'trust-required' };
  if (!(error instanceof MachineServiceError)) throw error;
  const reason = error.failure?.reason;
  if (
    reason === 'stale' ||
    reason === 'cleanup-pending' ||
    reason === 'storage-blocked' ||
    reason === 'tunnel-required' ||
    reason === 'busy' ||
    reason === 'invalid-selection'
  )
    return { status: reason };

  const outcome = error.enrollment;
  if (!outcome || outcome.status === 'paired') throw error;
  if ('compensation' in outcome) {
    const { remoteRevocation, localCleanup } = outcome.compensation;
    const compensation = {
      remoteRevocation:
        remoteRevocation.status === 'cleanup-failed'
          ? { status: 'failed' as const, tokenId: remoteRevocation.tokenId }
          : { status: remoteRevocation.status },
      localCleanup,
    };
    if (outcome.status === 'rejected-grant')
      return {
        status: outcome.status,
        reason: outcome.reason,
        expectedWorkspaceIds: outcome.expectedWorkspaceIds,
        grantedWorkspaceIds: outcome.grantedWorkspaceIds,
        compensation,
      };
    return { status: outcome.status, compensation };
  }
  return {
    status:
      outcome.status === 'acknowledgment-required'
        ? 'acknowledgement-required'
        : outcome.status,
  };
}

function hostKeyFailure(
  error: unknown,
): Extract<MachinesHostKeyObserveResult, { status: 'failed' }> {
  if (error instanceof MachineServiceError && error.failure?.reason === 'stale')
    return { status: 'failed', reason: 'stale' };
  if (!(error instanceof SshHostTrustError)) throw error;
  return { status: 'failed', reason: error.reason };
}

function tunnelCleanupResult(
  result: TunnelKeyCleanup,
): MachinesTunnelCleanupResult {
  if (result.status !== 'pending') return { status: result.status };
  return {
    status: 'pending',
    operationId: result.operationId,
    ...(result.reason === 'sudo-password-required' && result.terminalCommand
      ? { terminalCommand: result.terminalCommand }
      : {}),
  };
}

@injectable()
export class MachinesRpcHandlers {
  constructor(
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(MachinesService) private readonly machines: MachinesService,
  ) {}
  register(): void {
    for (const method of MACHINES_RPC_METHOD_NAMES) {
      this.rpcHandler.registerMethod(method, async (params: unknown) => {
        const parsed = MACHINES_RPC_PARAMS_SCHEMAS[method].safeParse(params);
        if (!parsed.success)
          throw new RpcUserError(
            'Invalid machine parameters',
            'INVALID_PARAMS',
          );
        try {
          return await this.dispatch(method, parsed.data);
        } catch (error) {
          throw mapMachineError(error);
        }
      });
    }
  }
  private async dispatch(
    method: MachinesRpcMethodName,
    params: unknown,
  ): Promise<unknown> {
    switch (method) {
      case 'machines:list':
        return this.machines.list();
      case 'machines:sshAliases':
        return this.machines.sshAliases();
      case 'machines:add': {
        const { alias, draft } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.add(alias, draft);
      }
      case 'machines:pair': {
        const { machineId, code, ...options } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.pairResult(this.machines.pair(machineId, code, options));
      }
      case 'machines:pairViaSsh': {
        const { machineId, ...options } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.pairResult(this.machines.pairViaSsh(machineId, options));
      }
      case 'machines:remove': {
        const { machineId, mode, revision } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          const result = await this.machines.remove(machineId, mode, revision);
          return MachinesProfileRemoveResultSchema.parse({
            status: 'removed',
            hadCredential: result.credentialExisted,
            revokeAttempted: result.revokeAttempted,
            revokedOnWorker: result.revokedOnWorker,
            remoteRevocation: result.revokedOnWorker
              ? 'revoked'
              : result.revokeAttempted
                ? 'unknown'
                : 'not-attempted',
            tunnelCleanup: result.cleanup,
          });
        } catch (error) {
          if (error instanceof SshHostTrustError)
            return {
              status: error.reason === 'stale' ? 'stale' : 'trust-required',
            };
          if (!(error instanceof MachineServiceError)) throw error;
          const failure = error.failure;
          if (failure?.reason === 'tunnel-cleanup-pending')
            return MachinesProfileRemoveResultSchema.parse({
              status: 'cleanup-pending',
              cleanup: tunnelCleanupResult(failure.cleanup),
            });
          if (
            failure?.reason === 'stale' ||
            failure?.reason === 'local-delete-failed'
          )
            return { status: failure.reason };
          throw error;
        }
      }
      case 'machines:retry':
        return this.machines.retry(
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params).machineId,
        );
      case 'machines:readiness':
        return this.machines.readiness(
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params).machineId,
        );
      case 'machines:workspaces':
        return this.machines
          .call(
            MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params).machineId,
            'workspaces.list',
            {},
          )
          .then((workspaces) => ({ workspaces }));
      case 'machines:sessions': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines
          .call(p.machineId, 'sessions.list', { workspaceId: p.workspaceId })
          .then((sessions) => ({ sessions }));
      }
      case 'machines:session.attach': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.attach(p.machineId, p.sessionId);
      }
      case 'machines:session.detach': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.detach(p.machineId, p.sessionId);
      }
      case 'machines:session.replay': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.attach(p.machineId, p.sessionId, p.afterSeq);
      }
      case 'machines:session.start': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.call(p.machineId, 'session.start', {
          workspaceId: p.workspaceId,
          prompt: p.prompt,
          ...(p.name ? { name: p.name } : {}),
        });
      }
      case 'machines:session.continue': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.call(p.machineId, 'session.continue', {
          sessionId: p.sessionId,
          prompt: p.prompt,
        });
      }
      case 'machines:session.stop': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.call(p.machineId, 'session.stop', {
          sessionId: p.sessionId,
        });
      }
      case 'machines:permission.respond': {
        const p = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return this.machines.call(p.machineId, 'permission.respond', {
          sessionId: p.sessionId,
          requestId: p.requestId,
          decision: p.decision,
          ...(p.reason ? { reason: p.reason } : {}),
        });
      }
      case 'machines:chat':
        return unavailableChat(
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params),
        );
      case 'machines:draft.create':
        return MachineDraftSchema.parse(
          await this.machines.draftCreate(
            MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params),
          ),
        );
      case 'machines:draft.update': {
        const { alias, profile, ...ref } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        return MachineDraftSchema.parse(
          await this.machines.draftUpdate(ref, alias, profile),
        );
      }
      case 'machines:draft.cancel': {
        const result = await this.machines.draftCancel(
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params),
        );
        return MachinesTunnelCleanupResultSchema.parse(
          tunnelCleanupResult(result),
        );
      }
      case 'machines:draft.save': {
        const ref = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          return MachinesDraftSaveResultSchema.parse(
            await this.machines.draftSave(ref),
          );
        } catch (error) {
          if (
            error instanceof MachineServiceError &&
            error.failure?.reason === 'stale'
          )
            return { status: 'stale' };
          throw error;
        }
      }
      case 'machines:hostKey.observe': {
        const target = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          return MachinesHostKeyObserveResultSchema.parse(
            await this.machines.hostKeyObserve(target),
          );
        } catch (error) {
          return hostKeyFailure(error);
        }
      }
      case 'machines:hostKey.confirm': {
        const { target, observationId, expectedFingerprint } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          return MachinesHostKeyConfirmResultSchema.parse(
            await this.machines.hostKeyConfirm(
              target,
              observationId,
              expectedFingerprint,
            ),
          );
        } catch (error) {
          return hostKeyFailure(error);
        }
      }
      case 'machines:tunnel.install': {
        const { operationId, ...ref } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          const result = await this.machines.tunnelInstall(ref, operationId);
          return MachinesTunnelInstallResultSchema.parse(
            result.status === 'verified'
              ? {
                  status: 'verified',
                  checks: result.checks,
                  operationId: result.intent.operationId,
                }
              : {
                  status: 'failed',
                  reason: result.reason,
                  checks: result.checks,
                  cleanup: tunnelCleanupResult(result.cleanup),
                  ...(result.reason === 'sudo-password-required' &&
                  result.terminalCommand
                    ? { terminalCommand: result.terminalCommand }
                    : {}),
                },
          );
        } catch (error) {
          const reason =
            error instanceof SshHostTrustError
              ? error.reason === 'stale'
                ? 'stale'
                : 'trust-required'
              : error instanceof MachineServiceError
                ? error.failure?.reason
                : undefined;
          if (
            reason !== 'trust-required' &&
            reason !== 'stale' &&
            reason !== 'storage-blocked' &&
            reason !== 'cleanup-pending'
          )
            throw error;
          return {
            status: 'failed',
            reason,
            cleanup: { status: 'not-needed' },
          };
        }
      }
      case 'machines:tunnel.cleanup': {
        const { target, operationId } =
          MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        const result = await this.machines.tunnelCleanup(target, operationId);
        return MachinesTunnelCleanupResultSchema.parse(
          tunnelCleanupResult(result),
        );
      }
      case 'machines:inventory': {
        const ref = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          return MachinesInventoryResultSchema.parse(
            await this.machines.inventory(ref),
          );
        } catch (error) {
          if (
            error instanceof MachineServiceError &&
            error.failure?.reason === 'stale'
          )
            return { ...ref, status: 'stale' };
          throw error;
        }
      }
      case 'machines:storage.preflight':
        return MachinesStoragePreflightResultSchema.parse(
          await this.machines.storagePreflight(
            MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params),
          ),
        );
      case 'machines:profile.apply': {
        const {
          machineId,
          revision,
          profile,
          observationId,
          expectedFingerprint,
        } = MACHINES_RPC_PARAMS_SCHEMAS[method].parse(params);
        try {
          const { machine } = await this.machines.saveProfile(
            machineId,
            revision,
            profile,
            observationId,
            expectedFingerprint,
          );
          return MachinesProfileApplyResultSchema.parse({
            status: 'applied',
            machine,
          });
        } catch (error) {
          if (error instanceof SshHostTrustError)
            return {
              status:
                error.reason === 'stale' ||
                error.reason === 'fingerprint-mismatch'
                  ? error.reason
                  : 'trust-required',
            };
          const reason =
            error instanceof MachineServiceError && error.failure?.reason;
          if (reason === 'stale' || reason === 'cleanup-pending')
            return { status: reason };
          throw error;
        }
      }
    }
  }

  private async pairResult(work: ReturnType<MachinesService['pair']>) {
    try {
      const { machine } = await work;
      return MachinesProfilePairResultSchema.parse({
        status: 'paired',
        machine,
      });
    } catch (error) {
      return MachinesProfilePairResultSchema.parse(pairingFailure(error));
    }
  }
}
