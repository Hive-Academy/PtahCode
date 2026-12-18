import { z } from 'zod';
import type { CodexBackgroundExecutionProfile } from './codex-execution-profile';
import {
  buildCodexDisabledMcpServerEntries,
  buildCodexPtahMcpServerEntry,
  codexDisabledMcpServerSchema,
  codexIsolatedFeatures,
  codexPtahMcpServerSchema,
  codexThreadMcpServerNameSchema,
} from './codex-lane-thread-config';
import type { CodexMcpSecrets } from './codex-runtime.types';

const commonConfig = z.strictObject({
  agents: z.strictObject({ enabled: z.literal(false) }),
  features: z.strictObject({
    plugins: z.literal(false),
    apps: z.literal(false),
  }),
  skills: z.strictObject({ include_instructions: z.literal(false) }),
  web_search: z.literal('disabled'),
  approval_policy: z.literal('never'),
});

export const codexBackgroundThreadConfigSchema = z.discriminatedUnion('sandbox', [
  z.strictObject({
    sandbox: z.literal('workspace-write'),
    ephemeral: z.literal(true),
    config: commonConfig.extend({
      sandbox_workspace_write: z.strictObject({
        network_access: z.literal(false),
        writable_roots: z.tuple([z.string().min(1)]),
        exclude_slash_tmp: z.literal(true),
        exclude_tmpdir_env_var: z.literal(true),
      }),
      mcp_servers: z.strictObject({ ptah: codexPtahMcpServerSchema }).optional(),
    }),
  }),
  z.strictObject({
    sandbox: z.literal('read-only'),
    ephemeral: z.literal(true),
    config: commonConfig.extend({
      features: commonConfig.shape.features.extend({
        shell_tool: z.literal(false),
        unified_exec: z.literal(false),
        apply_patch_freeform: z.literal(false),
      }),
      mcp_servers: z.record(codexThreadMcpServerNameSchema, codexDisabledMcpServerSchema).optional(),
    }),
  }),
]);

export type CodexBackgroundThreadConfig = z.output<typeof codexBackgroundThreadConfigSchema>;

/** Build the policy-specific thread/start fields and config overrides. */
export function buildCodexBackgroundThreadConfig(
  profile: CodexBackgroundExecutionProfile,
  secrets: CodexMcpSecrets = new Map(),
): CodexBackgroundThreadConfig {
  if (profile.consumer !== 'background' || profile.background === undefined)
    throw new Error('Codex background thread config requires a background profile');

  const common = {
    agents: { enabled: false },
    features: codexIsolatedFeatures,
    skills: { include_instructions: false },
    web_search: 'disabled',
    approval_policy: 'never',
  };
  let candidate: unknown;
  switch (profile.background.toolPolicy) {
    case 'default': {
      const ptah = profile.mcpServers.find((server) => server.name === 'ptah');
      candidate = {
        sandbox: 'workspace-write',
        ephemeral: true,
        config: {
          ...common,
          sandbox_workspace_write: {
            network_access: false,
            writable_roots: [profile.cwd],
            exclude_slash_tmp: true,
            exclude_tmpdir_env_var: true,
          },
          ...(ptah && {
            mcp_servers: Object.fromEntries([
              buildCodexPtahMcpServerEntry(ptah, secrets, 'background'),
            ]),
          }),
        },
      };
      break;
    }
    case 'none': {
      const disabled = buildCodexDisabledMcpServerEntries(profile.background.disabledUserMcpServers);
      candidate = {
        sandbox: 'read-only',
        ephemeral: true,
        config: {
          ...common,
          features: {
            ...common.features,
            shell_tool: false,
            unified_exec: false,
            apply_patch_freeform: false,
          },
          ...(disabled.length > 0 && { mcp_servers: Object.fromEntries(disabled) }),
        },
      };
      break;
    }
  }
  const parsed = codexBackgroundThreadConfigSchema.safeParse(candidate);
  if (!parsed.success) throw new Error('Invalid Codex background thread config');
  if (
    parsed.data.sandbox === 'read-only' &&
    profile.background.disabledUserMcpServers.some(
      (name) => !Object.hasOwn(parsed.data.config.mcp_servers ?? {}, name),
    )
  ) {
    throw new Error('Invalid Codex background MCP server names');
  }
  return parsed.data;
}
