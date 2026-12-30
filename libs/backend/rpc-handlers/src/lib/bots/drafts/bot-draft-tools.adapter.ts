import {
  BotDraftError,
  type BotDraftService,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  BOT_DRAFT_TOOL_ERROR_CODES,
  type BotDraftStatusToolResult,
  type BotGetToolResult,
  type BotListToolResult,
  type BotProposeToolResult,
} from '@ptah-extension/shared';
import type {
  BotDraftCaller,
  BotDraftToolsPort,
} from '@ptah-extension/vscode-lm-tools';

export type BotDraftToolsServiceResolver = () => Pick<
  BotDraftService,
  | 'listForAgent'
  | 'getForAgent'
  | 'propose'
  | 'proposeUpdate'
  | 'statusForAgent'
>;

const TOOL_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  BOT_DRAFT_TOOL_ERROR_CODES,
);

function mapToolError(error: unknown): unknown {
  if (error instanceof BotDraftError) {
    if (TOOL_ERROR_CODE_SET.has(error.code)) {
      return error;
    }
    return new BotDraftError('UNAVAILABLE');
  }
  return error;
}

/**
 * Host adapter implementing `BotDraftToolsPort` over `BotDraftService`,
 * canonicalizing `caller.workspaceRoot` via `BotWorkspaceAuthorizationPort`.
 */
export class BotDraftToolsAdapter implements BotDraftToolsPort {
  constructor(
    private readonly resolveService: BotDraftToolsServiceResolver,
    private readonly workspaceAuthorization: BotWorkspaceAuthorizationPort,
    private readonly resolveSessionId: (id: string) => string | null = () =>
      null,
  ) {}

  async list(raw: unknown, caller: BotDraftCaller): Promise<BotListToolResult> {
    return this.run(caller, (service, canonicalCaller) =>
      service.listForAgent(raw, canonicalCaller),
    );
  }

  async get(raw: unknown, caller: BotDraftCaller): Promise<BotGetToolResult> {
    return this.run(caller, (service, canonicalCaller) =>
      service.getForAgent(raw, canonicalCaller),
    );
  }

  async propose(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotProposeToolResult> {
    return this.run(caller, (service, canonicalCaller) =>
      service.propose(raw, canonicalCaller),
    );
  }

  async proposeUpdate(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotProposeToolResult> {
    return this.run(caller, (service, canonicalCaller) =>
      service.proposeUpdate(raw, canonicalCaller),
    );
  }

  async status(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotDraftStatusToolResult> {
    return this.run(caller, (service, canonicalCaller) =>
      service.statusForAgent(raw, canonicalCaller),
    );
  }

  private async run<T>(
    caller: BotDraftCaller,
    action: (
      service: ReturnType<BotDraftToolsServiceResolver>,
      canonicalCaller: BotDraftCaller,
    ) => Promise<T>,
  ): Promise<T> {
    const canonicalCaller = await this.canonicalizeCaller(caller);
    try {
      return await action(this.resolveService(), canonicalCaller);
    } catch (error: unknown) {
      throw mapToolError(error);
    }
  }

  private async canonicalizeCaller(
    caller: BotDraftCaller,
  ): Promise<BotDraftCaller> {
    caller = {
      ...caller,
      sessionId: this.resolveSessionId(caller.sessionId) ?? caller.sessionId,
      rootSessionId:
        this.resolveSessionId(caller.rootSessionId) ?? caller.rootSessionId,
    };
    if (caller.workspaceRoot === null) {
      return caller;
    }
    try {
      const authorizedRoot = await this.workspaceAuthorization.authorize(
        caller.workspaceRoot,
      );
      return { ...caller, workspaceRoot: authorizedRoot };
    } catch {
      return { ...caller, workspaceRoot: null };
    }
  }
}
