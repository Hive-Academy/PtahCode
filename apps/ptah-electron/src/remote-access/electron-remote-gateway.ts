import type { DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { runWithRpcSource } from '@ptah-extension/rpc-handlers';
import type {
  RemoteRendererGateway,
  RemoteMessageSource,
  RemoteFireAndForgetType,
  RemoteStartupConfig,
  RpcCall,
  RpcResponseEnvelope,
} from '@ptah-extension/remote-access';
import { readStartupConfig } from '../activation/startup-config-ipc';
import type { IpcBridge } from '../ipc/ipc-bridge';
import { admitRemoteWorkspaceParams } from './remote-workspace-admission';

export class ElectronRemoteGateway implements RemoteRendererGateway {
  constructor(
    private readonly container: DependencyContainer,
    private readonly bridge: Pick<
      IpcBridge,
      'dispatcher' | 'flushPendingPushes'
    >,
  ) {}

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
      return {
        type: 'rpc:response',
        success: false,
        correlationId: call.correlationId,
        error: 'This workspace is unavailable remotely.',
        errorCode: 'REMOTE_FORBIDDEN',
      };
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
    return runWithRpcSource(source, async () => {
      const result = await this.bridge.dispatcher.dispatchRpc(admitted, {
        source,
        diagnostics: 'redacted',
      });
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
