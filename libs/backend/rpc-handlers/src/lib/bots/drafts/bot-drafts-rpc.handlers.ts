import {
  BotDraftError,
  type BotDraftService,
  type BotDraftViewer,
} from '@ptah-extension/bots';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  BOT_DRAFT_RPC_ERROR_CODES,
  BOT_DRAFT_RPC_METHODS,
  BotDraftsRpcSchemas,
  type BotDraftRpcErrorCode,
  type BotDraftRpcMethod,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import { currentRpcSource } from '../../remote-access';

/** Supplied by each composition root; resolution must remain request-time. */
export type BotDraftServiceResolver = () => BotDraftService;

const DESKTOP_ONLY_METHODS: ReadonlySet<BotDraftRpcMethod> = new Set([
  'bots:draft-get',
  'bots:draft-check-name',
  'bots:draft-accept',
  'bots:draft-reject',
  'bots:draft-renew',
  'bots:draft-enable',
]);

const RPC_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  BOT_DRAFT_RPC_ERROR_CODES,
);

function mapDraftErrorToRpcCode(error: BotDraftError): BotDraftRpcErrorCode {
  if (RPC_ERROR_CODE_SET.has(error.code)) {
    return error.code as BotDraftRpcErrorCode;
  }
  if (error.code === 'DRAFT_LIMIT') {
    return 'DRAFT_NOT_PENDING';
  }
  if (
    error.code === 'NO_REVIEW_SURFACE' ||
    error.code === 'BOT_SESSION_REFUSED'
  ) {
    return 'INVALID_PARAMS';
  }
  return 'PERSISTENCE_UNAVAILABLE';
}

/**
 * RpcUserError carries only a message and a code, so the confirmations that
 * are missing and the invalid field go into the message text for the card.
 */
function describeDraftError(error: BotDraftError): string {
  const parts: string[] = [];
  if (error.confirmations && error.confirmations.length > 0) {
    parts.push(`confirmations: ${error.confirmations.join(', ')}`);
  }
  if (error.field) parts.push(`field: ${error.field}`);
  return parts.length > 0
    ? `${error.message} (${parts.join('; ')})`
    : error.message;
}

export class BotDraftsRpcHandlers {
  private registered = false;

  static readonly METHODS =
    BOT_DRAFT_RPC_METHODS satisfies readonly RpcMethodName[];

  constructor(
    private readonly rpcHandler: {
      registerMethod(
        name: string,
        handler: (params: unknown) => Promise<unknown>,
      ): void;
    },
    private readonly resolveService: BotDraftServiceResolver,
    private readonly workspace: Pick<IWorkspaceProvider, 'getWorkspaceFolders'>,
    private readonly logger: Pick<Logger, 'error'>,
  ) {}

  register(): void {
    if (this.registered) return;
    for (const method of BotDraftsRpcHandlers.METHODS) {
      this.rpcHandler.registerMethod(method, (raw: unknown) =>
        this.call(method, raw),
      );
    }
    this.registered = true;
  }

  private async call(
    method: BotDraftRpcMethod,
    raw: unknown,
  ): Promise<unknown> {
    if (DESKTOP_ONLY_METHODS.has(method)) {
      this.assertDesktopCaller();
    }

    const parsed = BotDraftsRpcSchemas[method].params.safeParse(raw);
    if (!parsed.success) {
      throw new RpcUserError('Invalid bot draft parameters.', 'INVALID_PARAMS');
    }

    let service: BotDraftService;
    try {
      service = this.resolveService();
    } catch {
      // DI errors can contain host paths and token names. Never expose them.
      throw new RpcUserError(
        'Bot draft storage is unavailable.',
        'PERSISTENCE_UNAVAILABLE',
      );
    }

    try {
      const viewer: BotDraftViewer = {
        workspaceRoots: this.workspace.getWorkspaceFolders(),
      };
      let result: unknown;
      switch (method) {
        case 'bots:draft-get': {
          const params = BotDraftsRpcSchemas['bots:draft-get'].params.parse(
            parsed.data,
          );
          const draft = await service.view(params.draftId, viewer);
          result = { draft };
          break;
        }
        case 'bots:draft-check-name':
          result = await service.checkName(parsed.data, viewer);
          break;
        case 'bots:draft-accept':
          result = await service.accept(parsed.data, viewer);
          break;
        case 'bots:draft-reject':
          result = await service.reject(parsed.data, viewer);
          break;
        case 'bots:draft-renew': {
          const draft = await service.renew(parsed.data, viewer);
          result = { draft };
          break;
        }
        case 'bots:draft-enable':
          result = await service.enable(parsed.data, viewer);
          break;
      }
      return BotDraftsRpcSchemas[method].result.parse(result);
    } catch (error: unknown) {
      this.rethrowMappedError(error);
    }
  }

  private assertDesktopCaller(): void {
    // Only a call that the desktop window made is a decision of the user. A
    // remote client and an in-process call (no dispatch scope) are refused.
    if (currentRpcSource().kind !== 'desktop') {
      throw new RpcUserError(
        'Bot drafts are accepted on the desktop only.',
        'REMOTE_FORBIDDEN',
      );
    }
  }

  private rethrowMappedError(error: unknown): never {
    if (error instanceof RpcUserError) {
      throw error;
    }
    if (error instanceof BotDraftError) {
      throw new RpcUserError(
        describeDraftError(error),
        mapDraftErrorToRpcCode(error),
      );
    }
    this.logger.error(
      '[RPC] Bot draft request failed',
      error instanceof Error ? error : new Error(String(error)),
    );
    throw new RpcUserError(
      'Bot draft request failed.',
      'PERSISTENCE_UNAVAILABLE',
    );
  }
}
