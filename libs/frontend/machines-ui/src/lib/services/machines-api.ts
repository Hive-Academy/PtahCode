import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import { MACHINES_RPC_PARAMS_SCHEMAS } from '@ptah-extension/shared';
import type {
  Delivery,
  Intent,
  Owner,
  Picked,
  Wait,
} from '@ptah-extension/chat-types';
import type {
  ChatIPC,
  ChatReply,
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

/** What the store knows about a view when an intent leaves the renderer. */
export interface RemoteChatContext {
  readonly connectionGeneration: number;
  /** Lease of the view. Allocate it before the first attach. */
  readonly leaseId: string;
  /** Fresh ID for this intent. Save it first, to reconcile a lost reply. */
  readonly operationId: string;
  /** Complete settings of the next turn. */
  readonly turn: { readonly settings: Picked; readonly wait: Wait } | null;
  /** Revision of the confirmed live settings. */
  readonly liveRevision: number | null;
}

export interface RemoteChatPorts {
  context(owner: Owner, intent: Intent): RemoteChatContext | null;
  /** Receives each worker reply. The promise only reports the delivery. */
  publish(owner: Owner, reply: ChatReply): void;
}

type RemoteTarget = Extract<Owner['target'], { kind: 'remote' }>;

const blocked = (reason: string): Delivery => ({ state: 'blocked', reason });
const DONE: Delivery = { state: 'done' };
const UNKNOWN: Delivery = {
  state: 'unknown',
  reason: 'Remote chat delivery could not be confirmed.',
};

/** Map one intent to its worker call, or to a result that needs no call. */
function chatRequest(
  owner: Owner,
  { location, binding }: RemoteTarget,
  intent: Intent,
  context: RemoteChatContext,
): Pick<ChatIPC, 'call' | 'view'> | Delivery {
  const { operationId } = context;
  const { workspaceId } = location;
  const session =
    binding.phase === 'bound'
      ? { workspaceId, sessionId: binding.sessionId }
      : null;
  const view = { ownerId: owner.ownerId, leaseId: context.leaseId };
  switch (intent.op) {
    case 'catalog':
    case 'selectModel':
      return { call: { method: 'models.list', params: { workspaceId } } };
    case 'selectMode': {
      // A draft has no live settings. Its mode goes out with the first turn.
      if (binding.phase === 'draft') return DONE;
      const target =
        session ?? (binding.phase === 'unbound' ? binding.work : null);
      if (!target || context.liveRevision === null)
        return blocked('The current mode is not confirmed yet.');
      return {
        call: {
          method: 'session.mode.set',
          params: {
            operationId,
            target,
            revision: context.liveRevision,
            mode: intent.input.mode,
          },
        },
      };
    }
    case 'send': {
      if (!context.turn) return blocked('The chat settings are not ready.');
      const turn = {
        operationId,
        workspaceId,
        prompt: intent.input.text,
        ...context.turn,
      };
      if (session)
        return {
          call: { method: 'session.continue', params: { ...turn, ...session } },
        };
      return binding.phase === 'draft'
        ? { call: { method: 'session.start', params: turn } }
        : blocked('This chat is still starting.');
    }
    case 'stop':
      return intent.input.work
        ? {
            call: {
              method: 'work.stop',
              params: { operationId, ...intent.input.work },
            },
          }
        : blocked('There is no current work to stop.');
    case 'permission':
      return intent.input.work
        ? {
            call: {
              method: 'permission.respond',
              params: {
                operationId,
                ...intent.input.work,
                requestId: intent.input.requestId,
                value: intent.input.value,
              },
            },
          }
        : blocked('This request is no longer current.');
    case 'question':
      return intent.input.work
        ? {
            call: {
              method: 'question.respond',
              params: {
                operationId,
                ...intent.input.work,
                requestId: intent.input.requestId,
                answers: intent.input.answers,
              },
            },
          }
        : blocked('This request is no longer current.');
    case 'list':
    case 'refresh':
      return { call: { method: 'work.list', params: {} } };
    case 'open':
    case 'subscribe':
    case 'replay':
      if (binding.phase === 'unbound')
        return { call: { method: 'work.get', params: binding.work } };
      return session
        ? {
            call: {
              method: 'session.attach',
              params: {
                ...session,
                ...(intent.op === 'replay'
                  ? { cursorPosition: intent.input }
                  : {}),
              },
            },
            view,
          }
        : blocked('This chat has no session yet.');
    case 'detach':
      return session
        ? { call: { method: 'session.detach', params: session }, view }
        : DONE;
    default:
      return blocked('This action is not available on a remote machine.');
  }
}

function chatDelivery(intent: Intent, reply: ChatReply): Delivery {
  const { response } = reply;
  if (!response.ok) {
    // The first request with this ID may have run.
    return response.error.code === 'ID_CONFLICT'
      ? UNKNOWN
      : blocked(response.error.reason);
  }
  const { result } = response;
  if ('operationId' in result && 'state' in result) {
    if (result.state === 'refused' && 'error' in result)
      return blocked(result.error.reason);
    // `work.get` returns a work item, which has both keys and a turn.
    return result.state === 'unknown' && !('turnId' in result) ? UNKNOWN : DONE;
  }
  if (intent.op === 'selectModel' && reply.method === 'models.list') {
    const { model, effort } = intent.input;
    const available =
      'models' in result &&
      result.models.some(
        (entry) =>
          entry.id === model &&
          (effort === null
            ? entry.efforts.length === 0
            : entry.efforts.includes(effort)),
      );
    return available
      ? DONE
      : blocked('This model or effort is not available on the machine.');
  }
  return DONE;
}

/** Calls that change nothing on the worker, so a lost reply is harmless. */
const READ_METHODS: ReadonlySet<ChatIPC['call']['method']> = new Set<
  ChatIPC['call']['method']
>([
  'session.attach',
  'session.detach',
  'models.list',
  'operation.get',
  'work.list',
  'work.watch',
  'work.get',
  'capacity.get',
]);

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

  /** One `machines:chat` call. Electron main checks it and adds the identity. */
  public chat(input: ChatIPC): Promise<RpcResult<ChatReply>> {
    return this.securityCall('machines:chat', input);
  }

  /**
   * Transport for view-scoped {@link RemoteChatAdapter} instances. Stays
   * blocked without ports, which no caller supplies until chat is activated.
   */
  public createChatTransport(ports?: RemoteChatPorts): UITransport {
    const transport: UITransport = async (owner, intent) => {
      const context = ports?.context(owner, intent);
      if (!ports || !context || owner.target.kind !== 'remote')
        return blocked('Remote chat transport is unavailable.');
      const { machineId, workerId } = owner.target.location;
      if (intent.op === 'retryConnection') {
        const result = await this.retry(machineId);
        return result.isSuccess()
          ? DONE
          : blocked(result.error ?? 'The machine is unreachable.');
      }
      const request = chatRequest(owner, owner.target, intent, context);
      if ('state' in request) return request;
      const input = {
        machineId,
        workerId,
        connectionGeneration: context.connectionGeneration,
        ...request,
      } as ChatIPC;
      if (
        !MACHINES_RPC_PARAMS_SCHEMAS['machines:chat'].safeParse(input).success
      )
        return blocked('The chat request is invalid.');
      const result = await this.chat(input);
      if (!result.isSuccess() || result.data.method !== input.call.method)
        return READ_METHODS.has(input.call.method)
          ? blocked(result.error ?? 'The machine did not answer.')
          : UNKNOWN;
      ports.publish(owner, result.data);
      return chatDelivery(intent, result.data);
    };
    // All transports of this window refuse a draft that one of them sent.
    return Object.assign(transport, { draftScope: this });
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
