/**
 * RPC of the Spaces (`space:*`, issue 2016), desktop only.
 *
 * `space:saveConnection` carries the app key, so these methods write no log
 * line. `RpcHandler` also redacts the `space:` namespace.
 *
 * Host gating is data: the manifest entry requires `spaces`, which only the
 * Electron profile enables.
 */

import { inject, injectable } from 'tsyringe';
import type { z } from 'zod';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { ISpaceHost } from '@ptah-extension/platform-core';
import { RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import type { RpcHandler } from '@ptah-extension/vscode-core';
import type {
  RpcMethodName,
  RpcMethodResult,
  SpaceRpcMethodRegistry,
} from '@ptah-extension/shared';
import { currentRpcSource } from '../remote-access';
import {
  SpaceAppRequestParamsSchema,
  SpaceBindSessionParamsSchema,
  SpaceNavigateResultParamsSchema,
  SpaceCloseParamsSchema,
  SpaceListParamsSchema,
  SpaceNoParamsSchema,
  SpaceOpenParamsSchema,
  SpaceRemoveConnectionParamsSchema,
  SpaceReportStateParamsSchema,
  SpaceSaveConnectionParamsSchema,
} from './space-rpc.schema';

@injectable()
export class SpaceRpcHandlers {
  static readonly METHODS = [
    'space:listConnections',
    'space:saveConnection',
    'space:removeConnection',
    'space:list',
    'space:open',
    'space:appRequest',
    'space:close',
    'space:reportState',
    'space:bindSession',
    'space:navigateResult',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(PLATFORM_TOKENS.SPACE_HOST) private readonly host: ISpaceHost,
  ) {}

  register(): void {
    this.on('space:listConnections', SpaceNoParamsSchema, async () => ({
      connections: await this.host.listConnections(),
    }));
    this.on('space:saveConnection', SpaceSaveConnectionParamsSchema, (params) =>
      this.host.saveConnection(params),
    );
    this.on(
      'space:removeConnection',
      SpaceRemoveConnectionParamsSchema,
      ({ connectionId }) => this.host.removeConnection(connectionId),
    );
    this.on('space:list', SpaceListParamsSchema, (params) =>
      this.host.listSpaces(params),
    );
    this.on('space:open', SpaceOpenParamsSchema, (params) =>
      this.host.openSpace(params),
    );
    this.on('space:appRequest', SpaceAppRequestParamsSchema, (params) =>
      this.host.appRequest(params),
    );
    this.on('space:close', SpaceCloseParamsSchema, (params) =>
      this.host.closeSpace(params),
    );
    this.on('space:bindSession', SpaceBindSessionParamsSchema, (params) =>
      this.host.bindSession(params),
    );
    this.on('space:navigateResult', SpaceNavigateResultParamsSchema, (params) =>
      this.host.resolveNavigateResult(params),
    );
    this.on('space:reportState', SpaceReportStateParamsSchema, (params) =>
      this.host.reportSpaceState(params),
    );
  }

  private on<M extends keyof SpaceRpcMethodRegistry, P>(
    method: M,
    schema: z.ZodType<P>,
    run: (params: P) => Promise<RpcMethodResult<M>>,
  ): void {
    this.rpcHandler.registerMethod(method, async (raw: unknown) => {
      if (currentRpcSource().kind !== 'desktop') {
        throw new RpcUserError(
          `${method} is available in the desktop app only.`,
          'REMOTE_FORBIDDEN',
        );
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        throw new RpcUserError(`${method}: invalid params`, 'INVALID_PARAMS');
      }
      return run(parsed.data);
    });
  }
}
