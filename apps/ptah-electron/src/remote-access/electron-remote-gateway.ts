import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { runWithRpcSource } from '@ptah-extension/rpc-handlers';
import type {
  DispatchOutcome,
  RemoteRendererGateway,
  RemoteMessageSource,
  RemoteFireAndForgetType,
  RemoteStartupConfig,
  RemoteUploadClaims,
  RpcCall,
  RpcResponseEnvelope,
} from '@ptah-extension/remote-access';
import { readStartupConfig } from '../activation/startup-config-ipc';
import type { IpcBridge } from '../ipc/ipc-bridge';
import { admitRemoteWorkspaceParams } from './remote-workspace-admission';
import {
  rewriteRemoteAttachments,
  type AttachmentClaims,
} from './remote-attachment-refs';

/** The upload-store operations the gateway uses around one dispatch. */
export type GatewayUploadClaims = AttachmentClaims &
  Pick<RemoteUploadClaims, 'observeDispatch'>;

function refusal(call: RpcCall, error: string): RpcResponseEnvelope {
  return {
    type: 'rpc:response',
    success: false,
    correlationId: call.correlationId,
    error,
    errorCode: 'REMOTE_FORBIDDEN',
  };
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** T1/T2 input from a reply: chat results carry `cancelled`, `success`, `sessionId`, `settled`, `queueState`. */
function dispatchOutcome(result: {
  success: boolean;
  data?: unknown;
}): DispatchOutcome {
  if (!result.success) return { kind: 'failed' };
  const data = result.data;
  if (!isPlain(data)) return { kind: 'replied' };
  if (data['cancelled'] === true) return { kind: 'cancelled' };
  if (data['success'] === false) return { kind: 'failed' };
  const { sessionId, settled, queueState } = data;
  return {
    kind: 'replied',
    ...(typeof sessionId === 'string' ? { sessionId } : {}),
    ...(settled === true ? { settled } : {}),
    ...(queueState === 'queued' || queueState === 'admitted'
      ? { queueState }
      : {}),
  };
}

export class ElectronRemoteGateway implements RemoteRendererGateway {
  /** Set by the registration once the service that owns the store exists. */
  private uploadClaims?: GatewayUploadClaims;

  constructor(
    private readonly container: DependencyContainer,
    private readonly bridge: Pick<
      IpcBridge,
      'dispatcher' | 'flushPendingPushes'
    >,
  ) {}

  /** Until this runs, every call that carries attachment refs is refused. */
  setUploadClaims(claims: GatewayUploadClaims): void {
    this.uploadClaims = claims;
  }

  async dispatchRpc(
    call: RpcCall,
    source: RemoteMessageSource,
  ): Promise<RpcResponseEnvelope> {
    const admission = await admitRemoteWorkspaceParams({
      method: call.method,
      params: call.params,
      source,
      registeredRoots: () => this.registeredWorkspaceFolders(),
    });
    if (!admission.allow)
      return refusal(call, 'This workspace is unavailable remotely.');
    // A remote switch runs on the registered spelling, never the caller's
    // alias, so the handler cannot record or create storage for a second name.
    const admitted =
      admission.switchPath === undefined
        ? call
        : {
            ...call,
            params: {
              ...(typeof call.params === 'object' ? call.params : null),
              path: admission.switchPath,
            },
          };
    const claims = this.uploadClaims;
    const attachments = await rewriteRemoteAttachments(
      admitted.method,
      admitted.params,
      claims,
      source.deviceId,
    );
    if (!attachments.ok) return refusal(call, 'Invalid request.');
    const { claimId } = attachments;
    const dispatched =
      attachments.params === admitted.params
        ? admitted
        : { ...admitted, params: attachments.params };
    return runWithRpcSource(source, async () => {
      let result: Awaited<ReturnType<IpcBridge['dispatcher']['dispatchRpc']>>;
      try {
        result = await this.bridge.dispatcher.dispatchRpc(dispatched, {
          source,
          diagnostics: 'redacted',
        });
      } catch (error) {
        if (claimId !== undefined)
          claims?.observeDispatch(claimId, { kind: 'failed' });
        throw error;
      }
      if (claimId !== undefined)
        claims?.observeDispatch(claimId, dispatchOutcome(result));
      this.bridge.flushPendingPushes();
      return {
        ...result,
        type: 'rpc:response' as const,
        correlationId: call.correlationId,
      };
    });
  }

  /** The folders the desktop user opened; the only roots a remote caller may name. */
  private registeredWorkspaceFolders(): readonly string[] {
    return this.container
      .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
      .getWorkspaceFolders();
  }

  dispatchFireAndForget(
    type: RemoteFireAndForgetType,
    message: Record<string, unknown>,
    source: RemoteMessageSource,
  ) {
    return runWithRpcSource(source, () =>
      this.bridge.dispatcher.dispatchFireAndForget(type, message, source),
    );
  }

  readStartupConfig(): RemoteStartupConfig {
    const {
      workspaceRoot,
      workspaceName,
      initialView,
      zoneChangeDetectionFallback,
      isDevInstance,
    } = readStartupConfig(this.container);
    return {
      workspaceRoot,
      workspaceName,
      platform: process.platform,
      initialView,
      zoneChangeDetectionFallback,
      isDevInstance,
    };
  }
}
