import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type {
  RpcMethodParams,
  RpcMethodResult,
  SpaceNavigateOutcome,
  SpaceNavigatePush,
  SpaceRpcMethodRegistry,
} from '@ptah-extension/shared';
import { SPACE_BRIDGE_ERROR } from '@ptah-extension/shared/mcp-apps-contracts';
import type {
  SpaceAppOutcome,
  SpaceAppRequest,
  SpaceHostPort,
  SpaceRef,
  SpaceReport,
} from './space-host-port';

// Main may run discovery, manifest, launch and resource requests before replying.
const SPACE_DISCOVERY_RPC_TIMEOUT_MS = 360_000;
const SPACE_APP_RPC_TIMEOUT_MS = 190_000;

@Injectable({ providedIn: 'root' })
export class RpcSpaceHostPort implements SpaceHostPort {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly window = inject(DOCUMENT).defaultView;

  // The desktop Space RPC registry does not provide an external-link opener.
  public readonly supportsOpenLink = false;

  public list(connectionId: string) {
    return this.call(
      'space:list',
      { connectionId },
      SPACE_DISCOVERY_RPC_TIMEOUT_MS,
    );
  }

  public async connection(connectionId: string) {
    const { connections } = await this.call('space:listConnections', {});
    return connections.find((connection) => connection.id === connectionId);
  }

  public open(spaceId: string, path?: string) {
    return this.call(
      'space:open',
      { spaceId, ...(path ? { path } : {}) },
      SPACE_DISCOVERY_RPC_TIMEOUT_MS,
    );
  }

  public async close(instanceId: string): Promise<void> {
    await this.call('space:close', { instanceId });
  }

  public saveConnection(connectionId: string, key: string) {
    return this.call('space:saveConnection', { connectionId, key });
  }

  public async appRequest(
    { instanceId }: SpaceRef,
    request: SpaceAppRequest,
  ): Promise<SpaceAppOutcome> {
    if (!instanceId) {
      return {
        ok: false,
        error: {
          code: SPACE_BRIDGE_ERROR.internalError,
          message: 'Space is closed',
        },
      };
    }
    try {
      return await this.call(
        'space:appRequest',
        { ...request, instanceId },
        SPACE_APP_RPC_TIMEOUT_MS,
      );
    } catch {
      return {
        ok: false,
        error: {
          code: -32002,
          message: 'App server unreachable',
          data: { reason: 'network' },
        },
      };
    }
  }

  public async openLink(): Promise<SpaceAppOutcome> {
    return {
      ok: false,
      error: {
        code: SPACE_BRIDGE_ERROR.methodNotFound,
        message: 'Method not supported',
      },
    };
  }

  public refreshManifest(spaceId: string) {
    return this.call(
      'space:reportState',
      { spaceId, menuChanged: true },
      SPACE_DISCOVERY_RPC_TIMEOUT_MS,
    );
  }

  public report({ spaceId }: SpaceRef, report: SpaceReport): void {
    if (spaceId && report.kind === 'location') {
      // degradation-audit: optional-capability - persisting the last path is best effort.
      void this.call('space:reportState', { spaceId, path: report.path }).catch(
        () => undefined,
      );
    }
  }

  public onTeardown(space: SpaceRef, teardown: () => void): () => void {
    const listener = (event: MessageEvent) => {
      // Only the preload's local push event, never iframe postMessage traffic.
      if (event.source !== null) return;
      const message = event.data as {
        type?: string;
        payload?: { host?: string; spaceKey?: string; instanceId?: string };
      } | null;
      const payload = message?.payload;
      if (
        message?.type === MESSAGE_TYPES.SPACE_TEARDOWN &&
        payload?.host === space.host &&
        payload.spaceKey === space.spaceKey &&
        (payload.instanceId === undefined ||
          payload.instanceId === space.instanceId)
      )
        teardown();
    };
    this.window?.addEventListener('message', listener);
    return () => this.window?.removeEventListener('message', listener);
  }

  public onNavigate(
    instanceId: string,
    navigate: (request: SpaceNavigatePush) => Promise<SpaceNavigateOutcome>,
    onReplyError: () => void,
  ): () => void {
    const listener = (event: MessageEvent) => {
      // The preload dispatches a local event. Frame messages have a WindowProxy source.
      if (event.source !== null) return;
      const message = event.data as {
        type?: string;
        payload?: SpaceNavigatePush;
      } | null;
      if (
        message?.type !== MESSAGE_TYPES.SPACE_NAVIGATE ||
        message.payload?.spaceInstanceId !== instanceId
      )
        return;
      const request = message.payload;
      // degradation-audit: reported - the page announces transport failures.
      void navigate(request)
        .then((outcome) =>
          this.call('space:navigateResult', {
            requestId: request.requestId,
            ...outcome,
          }),
        )
        .catch(onReplyError);
    };
    this.window?.addEventListener('message', listener);
    return () => this.window?.removeEventListener('message', listener);
  }

  private async call<T extends keyof SpaceRpcMethodRegistry>(
    method: T,
    params: RpcMethodParams<T>,
    timeout?: number,
  ): Promise<RpcMethodResult<T>> {
    const result = await this.rpc.call(
      method,
      params,
      timeout === undefined ? undefined : { timeout },
    );
    if (result.success && result.data !== undefined) return result.data;
    // RPC transport messages may include upstream details. Give the view a closed failure.
    throw new Error('Space RPC failed');
  }
}
