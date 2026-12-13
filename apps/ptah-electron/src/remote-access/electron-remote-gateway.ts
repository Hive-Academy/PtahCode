import type { DependencyContainer } from 'tsyringe';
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

export class ElectronRemoteGateway implements RemoteRendererGateway {
  constructor(
    private readonly container: DependencyContainer,
    private readonly bridge: Pick<
      IpcBridge,
      'dispatcher' | 'flushPendingPushes'
    >,
  ) {}

  dispatchRpc(
    call: RpcCall,
    source: RemoteMessageSource,
  ): Promise<RpcResponseEnvelope> {
    return runWithRpcSource(source, async () => {
      const result = await this.bridge.dispatcher.dispatchRpc(call, {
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
