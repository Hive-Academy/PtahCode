import { z } from 'zod';
import type { CodexLaneRequirements } from './codex-lane-profile';

export const identitySchema = z.strictObject({
  threadId: z.string().min(1),
  contextId: z.string().min(1),
  processGeneration: z.number().int().nonnegative(),
  normalizedHome: z.string().min(1),
  workspaceId: z.string().min(1),
  providerId: z.enum(['openai-codex', 'codex-api']),
  apiTransport: z.literal('env-key').optional(),
  profileFingerprint: z.string().min(1),
}).refine(identity =>
  (identity.providerId === 'codex-api') === (identity.apiTransport === 'env-key'),
);

// The provider is profile metadata only. Thread storage carries the transport.
export const apiProviderSchema = z.strictObject({
  id: z.literal('ptah-api'),
  envKey: z.literal('PTAH_CODEX_API_KEY'),
  baseUrl: z.literal('https://api.openai.com/v1'),
});

export const handledRequirements = [
  'agentsEnabled', 'pluginsEnabled', 'appsEnabled',
  'includeSkillInstructions', 'disabledUserMcpServers',
  'autoCompactTokens', 'toolOutputTokenLimit', 'webSearch',
  'ptahToolTimeoutSeconds', 'roleDelivery',
] satisfies readonly (keyof CodexLaneRequirements)[];
