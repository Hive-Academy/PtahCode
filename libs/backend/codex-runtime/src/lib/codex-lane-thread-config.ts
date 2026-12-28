/**
 * The 10b.0b lane transport must use this builder as the single lane MCP source
 * and must not combine it with dotted `mcp_servers.ptah` overrides from
 * `buildCodexMcpConfigOverrides`.
 */
import { z } from 'zod';
import { CODEX_PTAH_TOOL_TIMEOUT_SEC } from './codex-ptah-mcp';
import type {
  CodexExecutionProfile,
  CodexMcpServer,
  CodexMcpSecrets,
} from './codex-runtime.types';

export const codexIsolatedFeatures = Object.freeze({ plugins: false, apps: false } as const);

export const codexDisabledMcpServerSchema = z.strictObject({ enabled: z.literal(false) });
export const codexPtahMcpServerSchema = z.strictObject({
  url: z.url(),
  tool_timeout_sec: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  default_tools_approval_mode: z.literal('approve'),
  http_headers: z.strictObject({ Authorization: z.string().min(1) }).optional(),
});
export const codexThreadMcpServerNameSchema = z
  .string()
  .min(1)
  .refine((name) => name.trim().length > 0 && !name.includes('\0'));
const laneServers = z
  .record(
    codexThreadMcpServerNameSchema,
    z.union([codexDisabledMcpServerSchema, codexPtahMcpServerSchema]),
  )
  .refine((servers) =>
    Object.entries(servers).every(([name, server]) =>
      name === 'ptah' ? 'url' in server : 'enabled' in server,
    ),
  );

/** The only config keys a lane may send in a thread/start or thread/resume frame. */
export const codexLaneThreadConfigSchema = z.strictObject({
  agents: z.strictObject({ enabled: z.literal(false) }),
  features: z.strictObject({
    plugins: z.literal(false),
    apps: z.literal(false),
  }),
  skills: z.strictObject({ include_instructions: z.literal(false) }),
  model_auto_compact_token_limit: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  tool_output_token_limit: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  web_search: z.enum(['live', 'disabled']),
  approval_policy: z.literal('never'),
  mcp_servers: laneServers.optional(),
});

type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type CodexLaneThreadConfig = DeepReadonly<
  z.output<typeof codexLaneThreadConfigSchema>
>;

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function buildCodexDisabledMcpServerEntries(
  names: readonly string[],
): [string, z.output<typeof codexDisabledMcpServerSchema>][] {
  return [...new Set(names)].sort().map((name) => [name, { enabled: false }]);
}

export function buildCodexPtahMcpServerEntry(
  ptah: CodexMcpServer,
  secrets: CodexMcpSecrets,
  consumer: 'lane' | 'background',
  timeoutSeconds?: number,
): ['ptah', z.output<typeof codexPtahMcpServerSchema>] {
  if (
    ptah.transport !== 'http' ||
    ptah.urlReference !== undefined ||
    Object.keys(ptah.headerReferences).length > 0
  ) {
    const label = consumer === 'lane' ? 'Lane' : 'Background';
    throw new Error(`${label} Ptah MCP server requires a plain HTTP URL`);
  }
  const token = ptah.authReference === undefined
    ? undefined
    : secrets.get(ptah.authReference);
  if (ptah.authReference !== undefined && !token)
    throw new Error(`Codex ${consumer} Ptah MCP credential is unavailable`);

  return [
    'ptah',
    {
      url: ptah.url,
      tool_timeout_sec:
        timeoutSeconds ?? ptah.toolTimeoutSec ?? CODEX_PTAH_TOOL_TIMEOUT_SEC,
      default_tools_approval_mode: 'approve',
      ...(token === undefined
        ? {}
        : { http_headers: { Authorization: `Bearer ${token}` } }),
    },
  ];
}

/** This builder is pure; only a validated lane profile may reach the runtime. */
export function buildCodexLaneThreadConfig(
  profile: CodexExecutionProfile,
  secrets: CodexMcpSecrets = new Map(),
): CodexLaneThreadConfig {
  if (profile.consumer !== 'lane' || profile.lane === undefined) {
    throw new Error('Codex lane thread config requires a lane profile');
  }
  const { lane } = profile;
  const ptahServers = profile.mcpServers.filter(
    (server) => server.name === 'ptah',
  );
  if (
    ptahServers.length > 1 ||
    profile.mcpServers.length !== ptahServers.length
  ) {
    throw new Error('Lane MCP config accepts only one Ptah server');
  }
  const ptah = ptahServers[0];
  if (ptah === undefined && lane.ptahToolTimeoutSeconds !== undefined) {
    throw new Error('Ptah tool timeout requires a Ptah MCP server');
  }
  const entries: [
    string,
    z.output<typeof codexDisabledMcpServerSchema | typeof codexPtahMcpServerSchema>,
  ][] = buildCodexDisabledMcpServerEntries(
    (lane.disabledUserMcpServers ?? []).filter((name) => name !== 'ptah'),
  );
  if (ptah !== undefined) {
    entries.push(
      buildCodexPtahMcpServerEntry(ptah, secrets, 'lane', lane.ptahToolTimeoutSeconds),
    );
  }
  const config = {
    agents: { enabled: false },
    features: codexIsolatedFeatures,
    skills: { include_instructions: false },
    ...(lane.autoCompactTokens
      ? { model_auto_compact_token_limit: lane.autoCompactTokens }
      : {}),
    ...(lane.toolOutputTokenLimit
      ? { tool_output_token_limit: lane.toolOutputTokenLimit }
      : {}),
    web_search: lane.webSearch ?? 'disabled',
    approval_policy: 'never',
    ...(entries.length > 0 ? { mcp_servers: Object.fromEntries(entries) } : {}),
  };
  const parsed = codexLaneThreadConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new Error('Invalid Codex lane thread config');
  }
  return freeze(parsed.data);
}
