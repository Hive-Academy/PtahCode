import { inject, injectable } from 'tsyringe';
import type { IParentActivationHost, ParentActivationResult } from '@ptah-extension/cli-agent-runtime';

import { CHAT_TOKENS } from '../tokens';
import type { ChatSessionService } from './chat-session.service';

@injectable()
export class ParentActivationHostAdapter implements IParentActivationHost {
  constructor(@inject(CHAT_TOKENS.SESSION) private readonly session: ChatSessionService) {}

  activateParentForDelivery(
    input: Parameters<IParentActivationHost['activateParentForDelivery']>[0],
  ): Promise<ParentActivationResult> {
    return this.session.activateForParentDelivery(input.parentSessionId, input.deliveryId);
  }
}
