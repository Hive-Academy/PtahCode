/**
 * RPC of the browser profile settings screen (`browserProfile:*`).
 *
 * These methods give agents rights in a browser with the user's logins, so
 * only the desktop window may call them. The remote gate refuses them too
 * (`HOST_ONLY`); the check here holds also when that gate has an error.
 *
 * Host gating is data: the manifest entry requires `browserProfiles`, which
 * only the Electron profile enables.
 */

import { inject, injectable } from 'tsyringe';
import type { z } from 'zod';
import { RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import type {
  BrowserProfileSaveResult,
  RpcMethodName,
} from '@ptah-extension/shared';
import { currentRpcSource } from '../remote-access';
import {
  BROWSER_PROFILE_ADMIN_TOKEN,
  type IBrowserProfileAdmin,
} from './browser-profile-admin.port';
import {
  NoParamsSchema,
  ProfileIdParamsSchema,
  SaveParamsSchema,
  SeenFingerprintSchema,
} from './browser-profile-rpc.schema';

@injectable()
export class BrowserProfileRpcHandlers {
  static readonly METHODS = [
    'browserProfile:getState',
    'browserProfile:save',
    'browserProfile:confirmPending',
    'browserProfile:discardPending',
    'browserProfile:revoke',
    'browserProfile:signIn',
    'browserProfile:erase',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    /** Absent when the host could not build the profiles; the app still starts. */
    @inject(BROWSER_PROFILE_ADMIN_TOKEN, { isOptional: true })
    private readonly admin?: IBrowserProfileAdmin,
  ) {}

  register(): void {
    this.on('browserProfile:getState', NoParamsSchema, (admin) =>
      admin.getState(),
    );
    this.on('browserProfile:save', SaveParamsSchema, (admin, params) =>
      admin.save(params),
    );
    this.on(
      'browserProfile:confirmPending',
      SeenFingerprintSchema,
      (admin, params) => admin.confirmPending(params.seenFingerprint),
    );
    this.on(
      'browserProfile:discardPending',
      SeenFingerprintSchema,
      (admin, params) => admin.discardPending(params.seenFingerprint),
    );
    this.on('browserProfile:revoke', NoParamsSchema, (admin) => admin.revoke());
    this.on('browserProfile:signIn', ProfileIdParamsSchema, (admin, params) =>
      admin.signIn(params.profileId),
    );
    this.on('browserProfile:erase', ProfileIdParamsSchema, (admin, params) =>
      admin.erase(params.profileId),
    );
  }

  private on<P>(
    method: (typeof BrowserProfileRpcHandlers.METHODS)[number],
    schema: z.ZodType<P>,
    run: (
      admin: IBrowserProfileAdmin,
      params: P,
    ) => Promise<BrowserProfileSaveResult>,
  ): void {
    this.rpcHandler.registerMethod(method, async (raw: unknown) => {
      if (currentRpcSource().kind !== 'desktop') {
        throw new RpcUserError(
          `${method} is available in the desktop app only.`,
          'REMOTE_FORBIDDEN',
        );
      }
      const parsed = schema.safeParse(raw ?? {});
      if (!parsed.success) {
        throw new RpcUserError(
          `${method}: the request is not valid.`,
          'INVALID_PARAMS',
        );
      }
      if (!this.admin) {
        return {
          success: false,
          error:
            'Browser profiles are not available. The Ptah log has the cause.',
        };
      }
      try {
        return await run(this.admin, parsed.data);
      } catch (error: unknown) {
        this.logger.error(
          `[RPC] ${method} failed`,
          error instanceof Error ? error : new Error(String(error)),
        );
        return { success: false, error: 'The browser settings call failed.' };
      }
    });
  }
}
