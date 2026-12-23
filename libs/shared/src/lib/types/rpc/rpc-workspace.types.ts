import { z } from 'zod';

// The GitHub setup contracts have no RPC names yet, so this exported file publishes them.
export * from './rpc-github-setup.types';

/** Most-recently-used workspaces the host remembers (newest first). */
export const RECENT_WORKSPACES_MAX = 8;

export const RecentWorkspaceSchema = z
  .object({
    path: z.string().min(1).max(4096),
    name: z.string().min(1).max(255),
    lastOpenedAt: z.number().int().nonnegative().safe(),
  })
  .strict();
export type RecentWorkspace = z.infer<typeof RecentWorkspaceSchema>;

export const WorkspaceListRecentParamsSchema = z.object({}).strict();
export type WorkspaceListRecentParams = z.infer<
  typeof WorkspaceListRecentParamsSchema
>;

export const WorkspaceListRecentResultSchema = z
  .object({
    workspaces: z.array(RecentWorkspaceSchema).max(RECENT_WORKSPACES_MAX),
  })
  .strict();
export type WorkspaceListRecentResult = z.infer<
  typeof WorkspaceListRecentResultSchema
>;

export const ACTIVATION_ID_MAX_CHARS = 256;
export const WORKSPACE_PATH_MAX_CHARS = 4096;

export const ActivationKeySchema = z
  .object({
    activationId: z.string().min(1).max(ACTIVATION_ID_MAX_CHARS),
    generation: z.number().int().nonnegative().safe(),
  })
  .strict();
export type ActivationKey = Readonly<z.infer<typeof ActivationKeySchema>>;

const ActivationBeginRequestSchema = z
  .object({
    action: z.literal('begin'),
    activationId: z.string().min(1).max(ACTIVATION_ID_MAX_CHARS),
  })
  .strict();

const ActivationCommitRequestSchema = ActivationKeySchema.extend({
  action: z.literal('commit'),
  expectedActive: z.string().min(1).max(WORKSPACE_PATH_MAX_CHARS).nullable(),
  register: z.boolean(),
}).strict();

const ActivationStatusRequestSchema = ActivationKeySchema.extend({
  action: z.literal('status'),
}).strict();

const ActivationInvalidateRequestSchema = ActivationKeySchema.extend({
  action: z.literal('invalidate'),
}).strict();

export const WorkspaceActivationRequestSchema = z.discriminatedUnion('action', [
  ActivationBeginRequestSchema,
  ActivationCommitRequestSchema,
  ActivationStatusRequestSchema,
  ActivationInvalidateRequestSchema,
]);

export type WorkspaceActivationRequest =
  | { readonly action: 'begin'; readonly activationId: string }
  | ({
      readonly action: 'commit';
      readonly expectedActive: string | null;
      readonly register: boolean;
    } & ActivationKey)
  | ({ readonly action: 'status' | 'invalidate' } & ActivationKey);

export const ActivationStateSchema = z.enum([
  'pending',
  'active',
  'failed',
  'superseded',
  'invalidated',
]);
export type ActivationState = z.infer<typeof ActivationStateSchema>;

export const ActivationResultSchema = ActivationKeySchema.extend({
  state: ActivationStateSchema,
  activePath: z.string().nullable(),
}).strict();
export type ActivationResult = Readonly<z.infer<typeof ActivationResultSchema>>;
