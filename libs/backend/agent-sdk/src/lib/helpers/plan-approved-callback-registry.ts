import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { loggableErrorName } from '@ptah-extension/shared';
import { CallbackRegistryBase } from './callback-registry.base';

export interface PlanApprovedPayload {
  readonly sessionId: string;
  readonly tabId?: string;
  readonly plan: string;
}

@injectable()
export class PlanApprovedCallbackRegistry extends CallbackRegistryBase<PlanApprovedPayload> {
  constructor(@inject(TOKENS.LOGGER) logger: Logger) {
    super(logger, 'PlanApprovedCallbackRegistry', (error) => new Error(loggableErrorName(error)));
  }
}
