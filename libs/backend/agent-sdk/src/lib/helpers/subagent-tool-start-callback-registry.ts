import { injectable, inject } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { CallbackRegistryBase } from './callback-registry.base';

export interface SubagentToolStartPayload {
  readonly toolUseId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly timestamp: number;
}

@injectable()
export class SubagentToolStartCallbackRegistry extends CallbackRegistryBase<SubagentToolStartPayload> {
  constructor(@inject(TOKENS.LOGGER) logger: Logger) {
    super(logger, 'SubagentToolStartCallbackRegistry');
  }
}
