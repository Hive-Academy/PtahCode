import type { z } from 'zod';
import type * as schemas from './rpc-bot-drafts.schemas';

/** Wire inputs and validated results for the bot draft RPC methods. */
export type BotDraftsRpcMethods = {
  [M in keyof typeof schemas.BotDraftsRpcSchemas]: {
    params: z.input<(typeof schemas.BotDraftsRpcSchemas)[M]['params']>;
    result: z.output<(typeof schemas.BotDraftsRpcSchemas)[M]['result']>;
  };
};
