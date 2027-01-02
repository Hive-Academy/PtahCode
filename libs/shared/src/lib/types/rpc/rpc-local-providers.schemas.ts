/**
 * Zod schema of the `provider:localHealth` params (TASK_2027_049_93ca).
 * Split from `rpc-local-providers.types.ts` so the main barrel stays zod-free.
 */

import { z } from 'zod';

import {
  LOCAL_HEALTH_PROVIDER_IDS,
  type ProviderLocalHealthParams,
} from './rpc-local-providers.types';

export const ProviderLocalHealthParamsSchema = z
  .object({ providerId: z.enum(LOCAL_HEALTH_PROVIDER_IDS) })
  .strict() satisfies z.ZodType<ProviderLocalHealthParams>;
