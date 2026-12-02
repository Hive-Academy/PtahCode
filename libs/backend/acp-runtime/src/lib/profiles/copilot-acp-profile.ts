import type { AcpPromptError } from '../acp-session-runtime';
import { toAcpMcpServer } from '../acp-mcp-servers';
import type { AcpSessionConfigEntry, AcpVendorProfile } from '../acp-vendor-profile';

/** GitHub Copilot CLI over the standard ACP stdio transport. */
export const copilotAcpProfile: AcpVendorProfile = {
  vendor: 'copilot',
  displayName: 'Copilot CLI',
  signInHint: 'Launch `copilot` in a terminal and run `/login`.',
  buildSpawn: () => ({ args: ['--acp'] }),
  strictAdvertisedControls: true,
  buildMcpServers: ({ mcp }, capabilities) =>
    mcp
      .filter((attachment) => {
        const transport = attachment.type ?? 'http';
        // ACP v1 supports stdio by default and advertises remote transports.
        return transport === 'stdio' || capabilities?.mcpCapabilities?.[transport] === true;
      })
      .map((attachment) => toAcpMcpServer(attachment)),
  effortConfigId: 'thought_level',
  sessionConfig: ({ model, reasoningEffort }) => {
    const entries: AcpSessionConfigEntry[] = [];
    if (model) entries.push({ configId: 'model', value: model, binding: true });
    if (reasoningEffort) {
      entries.push({ configId: 'thought_level', value: reasoningEffort, binding: true });
    }
    return entries;
  },
};

export interface CopilotPromptLimit {
  readonly kind: 'quota' | 'rate-limit';
  readonly resetsAt?: number;
}

/** Read only explicit fields on the prompt error envelope. */
export function copilotPromptLimit(
  error: AcpPromptError | undefined,
  observedAt = Date.now(),
): CopilotPromptLimit | undefined {
  if (!error) return undefined;
  const data = typeof error.data === 'object' && error.data !== null ? error.data : {};
  const code = 'code' in data ? data.code : undefined;
  const quota = code === 'quota_exhausted' || code === 'quota_exceeded' || code === 'insufficient_quota';
  const throttled = error.code === 429 ||
    ('status' in data && data.status === 429) ||
    ('statusCode' in data && data.statusCode === 429);
  if (!quota && !throttled) return undefined;
  const reset = 'resetsAt' in data ? data.resetsAt : 'resetAt' in data ? data.resetAt : undefined;
  const resetsAt = typeof reset === 'number'
    ? (reset < 100_000_000_000 ? reset * 1000 : reset)
    : typeof reset === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(reset)
      ? Date.parse(reset)
      : NaN;
  return {
    kind: quota ? 'quota' : 'rate-limit',
    ...(Number.isFinite(resetsAt) && resetsAt > observedAt && resetsAt <= 8.64e15 && { resetsAt }),
  };
}
