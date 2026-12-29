import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import { MACHINES_RPC_PARAMS_SCHEMAS } from '@ptah-extension/shared';
import type {
  MachineResult,
  MachinesHostKeyObserveParams,
  MachinesHostKeyObserveResult,
  MachinesRpcMethodRegistry,
  MachinesListResult,
  MachinesPermissionRespondParams,
  MachinesPermissionRespondResult,
  MachinesProfileApplyParams,
  MachinesProfileApplyResult,
  MachinesReadinessResult,
  MachinesRemoveResult,
  MachinesSessionAttachResult,
  MachinesSessionContinueResult,
  MachinesSessionDetachResult,
  MachinesSessionStartParams,
  MachinesSessionStartResult,
  MachinesSessionStopResult,
  MachinesSessionsResult,
  MachinesSshAliasesResult,
  MachinesWorkspacesResult,
} from '@ptah-extension/shared';
import type { UITransport } from './remote-chat-adapter';

/**
 * Typed wrapper over {@link ClaudeRpcService} for the `machines:*` methods
 * (`rpc-machines.types.ts`). One method per RPC, no state and no retries:
 * each returns the call's `RpcResult` so the caller sees `errorCode`
 * (`MACHINE_UNREACHABLE`, `SESSION_DRIVEN_ELSEWHERE`, ...) unchanged.
 * Electron main validates every params object with the strict zod schemas.
 */
@Injectable({ providedIn: 'root' })
export class MachinesApi {
  private readonly rpc = inject(ClaudeRpcService);

  public list(): Promise<RpcResult<MachinesListResult>> {
    return this.rpc.call('machines:list', {});
  }

  public sshAliases(): Promise<RpcResult<MachinesSshAliasesResult>> {
    return this.rpc.call('machines:sshAliases', {});
  }

  public add(alias: string): Promise<RpcResult<MachineResult>> {
    return this.rpc.call('machines:add', { alias });
  }

  public pair(params: MachinesRpcMethodRegistry['machines:pair']['params']) {
    return this.securityCall('machines:pair', params);
  }

  public pairViaSsh(
    params: MachinesRpcMethodRegistry['machines:pairViaSsh']['params'],
  ) {
    return this.securityCall('machines:pairViaSsh', params);
  }

  public remove(
    params: MachinesRpcMethodRegistry['machines:remove']['params'],
  ): Promise<RpcResult<MachinesRemoveResult>> {
    return this.securityCall('machines:remove', params);
  }

  public retry(machineId: string): Promise<RpcResult<MachineResult>> {
    return this.rpc.call('machines:retry', { machineId });
  }

  public readiness(
    machineId: string,
  ): Promise<RpcResult<MachinesReadinessResult>> {
    return this.rpc.call('machines:readiness', { machineId });
  }

  public workspaces(
    machineId: string,
  ): Promise<RpcResult<MachinesWorkspacesResult>> {
    return this.rpc.call('machines:workspaces', { machineId });
  }

  public sessions(
    machineId: string,
    workspaceId: string,
  ): Promise<RpcResult<MachinesSessionsResult>> {
    return this.rpc.call('machines:sessions', { machineId, workspaceId });
  }

  public attach(
    machineId: string,
    sessionId: string,
  ): Promise<RpcResult<MachinesSessionAttachResult>> {
    return this.rpc.call('machines:session.attach', { machineId, sessionId });
  }

  public detach(
    machineId: string,
    sessionId: string,
  ): Promise<RpcResult<MachinesSessionDetachResult>> {
    return this.rpc.call('machines:session.detach', { machineId, sessionId });
  }

  /** Re-attach from `afterSeq`: the worker resends every event after it. */
  public replay(
    machineId: string,
    sessionId: string,
    afterSeq: number,
  ): Promise<RpcResult<MachinesSessionAttachResult>> {
    return this.rpc.call('machines:session.replay', {
      machineId,
      sessionId,
      afterSeq,
    });
  }

  public start(
    params: MachinesSessionStartParams,
  ): Promise<RpcResult<MachinesSessionStartResult>> {
    return this.rpc.call('machines:session.start', params);
  }

  public continue(
    machineId: string,
    sessionId: string,
    prompt: string,
  ): Promise<RpcResult<MachinesSessionContinueResult>> {
    return this.rpc.call('machines:session.continue', {
      machineId,
      sessionId,
      prompt,
    });
  }

  public stop(
    machineId: string,
    sessionId: string,
  ): Promise<RpcResult<MachinesSessionStopResult>> {
    return this.rpc.call('machines:session.stop', { machineId, sessionId });
  }

  public respondPermission(
    params: MachinesPermissionRespondParams,
  ): Promise<RpcResult<MachinesPermissionRespondResult>> {
    return this.rpc.call('machines:permission.respond', params);
  }

  public draftCreate(
    params: MachinesRpcMethodRegistry['machines:draft.create']['params'],
  ) {
    return this.securityCall('machines:draft.create', params);
  }

  public draftUpdate(
    params: MachinesRpcMethodRegistry['machines:draft.update']['params'],
  ) {
    return this.securityCall('machines:draft.update', params);
  }

  public draftCancel(
    params: MachinesRpcMethodRegistry['machines:draft.cancel']['params'],
  ) {
    return this.securityCall('machines:draft.cancel', params);
  }

  public draftSave(
    params: MachinesRpcMethodRegistry['machines:draft.save']['params'],
  ) {
    return this.securityCall('machines:draft.save', params);
  }

  public hostKeyObserve(
    params: MachinesHostKeyObserveParams,
  ): Promise<RpcResult<MachinesHostKeyObserveResult>> {
    return this.securityCall('machines:hostKey.observe', params);
  }

  public hostKeyConfirm(
    params: MachinesRpcMethodRegistry['machines:hostKey.confirm']['params'],
  ) {
    return this.securityCall('machines:hostKey.confirm', params);
  }

  public tunnelInstall(
    params: MachinesRpcMethodRegistry['machines:tunnel.install']['params'],
  ) {
    return this.securityCall('machines:tunnel.install', params);
  }

  public tunnelCleanup(
    params: MachinesRpcMethodRegistry['machines:tunnel.cleanup']['params'],
  ) {
    return this.securityCall('machines:tunnel.cleanup', params);
  }

  public inventory(
    params: MachinesRpcMethodRegistry['machines:inventory']['params'],
  ) {
    return this.securityCall('machines:inventory', params);
  }

  public storagePreflight(
    params: MachinesRpcMethodRegistry['machines:storage.preflight']['params'],
  ) {
    return this.securityCall('machines:storage.preflight', params);
  }

  public profileApply(
    params: MachinesProfileApplyParams,
  ): Promise<RpcResult<MachinesProfileApplyResult>> {
    return this.securityCall('machines:profile.apply', params);
  }

  /**
   * Dormant transport seam for view-scoped {@link RemoteChatAdapter} instances.
   * Stays blocked until profile 2 chat IPC is connected.
   */
  public createChatTransport(): UITransport {
    return async () => ({
      state: 'blocked',
      reason: 'Remote chat transport is unavailable.',
    });
  }

  private securityCall<M extends keyof typeof MACHINES_RPC_PARAMS_SCHEMAS>(
    method: M,
    params: MachinesRpcMethodRegistry[M]['params'],
  ): Promise<RpcResult<MachinesRpcMethodRegistry[M]['result']>> {
    if (!MACHINES_RPC_PARAMS_SCHEMAS[method].safeParse(params).success) {
      return Promise.resolve(
        new RpcResult<MachinesRpcMethodRegistry[M]['result']>(
          false,
          undefined,
          'The machine request is invalid.',
        ),
      );
    }
    return this.rpc.call(method, params);
  }
}
