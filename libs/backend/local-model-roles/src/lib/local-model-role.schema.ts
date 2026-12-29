import { z } from 'zod';
import {
  BACKGROUND_ROLE_CELLS,
  CUSTOM_PROVIDER_ID_PATTERN,
  type BackgroundRole,
} from '@ptah-extension/shared';
import type { LocalModelRoleDescriptor } from './local-model-role.types';

function isBackgroundRole(value: string): value is BackgroundRole {
  return Object.prototype.hasOwnProperty.call(BACKGROUND_ROLE_CELLS, value);
}

/** Any role the shared matrix recognizes. Rejects a typo before it reaches storage. */
const BackgroundRoleIdSchema = z.string().refine(isBackgroundRole, {
  message: 'Unknown background role id.',
});

const ProviderIdSchema = z
  .string()
  .regex(CUSTOM_PROVIDER_ID_PATTERN, 'Provider id must be lowercase alphanumeric with hyphens.');

export const LocalModelRoleBudgetSchema = z.object({
  timeoutMs: z.number().int().positive(),
  maxTurns: z.number().int().positive(),
  maxToolEvents: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive().optional(),
});

export const LocalModelAdapterRefSchema = z.object({
  adapterId: z.string().min(1),
  adapterVersion: z.string().min(1),
  adapterPath: z.string().min(1),
});

export const LocalModelRoleDescriptorSchema = z
  .object({
    roleId: BackgroundRoleIdSchema,
    providerId: ProviderIdSchema,
    model: z.string(),
    enabled: z.boolean(),
    budget: LocalModelRoleBudgetSchema,
    adapter: LocalModelAdapterRefSchema.nullable(),
    device: z.enum(['gpu', 'cpu', 'remote']),
    exclusive: z.boolean(),
    concurrency: z.number().int().positive(),
    vramBudgetMiB: z.number().int().positive().optional(),
    sampling: z.record(z.string(), z.number()).optional(),
    trainingInterlock: z.enum(['yield', 'block']),
  })
  // An exclusive role holds the device alone: `concurrency` must stay at 1
  // (local-model-role.types.ts's own documented invariant on the field).
  .refine((value) => !value.exclusive || value.concurrency === 1, {
    message: 'An exclusive role must have concurrency 1.',
    path: ['concurrency'],
  });

export const LocalModelRoleDescriptorsSchema = z.array(LocalModelRoleDescriptorSchema);

/**
 * Compile-time-only check that the schema's inferred output satisfies the
 * hand-written `LocalModelRoleDescriptor` interface, so a field removed or
 * retyped on either side fails the build rather than drifting unnoticed.
 */
function assertDescriptorSchemaShape(
  value: z.infer<typeof LocalModelRoleDescriptorSchema>,
): LocalModelRoleDescriptor {
  return value;
}
void assertDescriptorSchemaShape;
