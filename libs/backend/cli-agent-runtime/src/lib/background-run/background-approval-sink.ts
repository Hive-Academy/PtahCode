import { ANTIGRAVITY_ACP_PTAH_MCP_NAME } from '@ptah-extension/acp-runtime';
import type {
  ProviderApprovalDecision,
  ProviderApprovalRequest,
  ProviderApprovalSink,
} from '@ptah-extension/provider-session-contracts';
import type { GeminiConnectionId } from '@ptah-extension/shared';

export type BackgroundAcpProviderId = GeminiConnectionId | 'kimi-cli' | 'copilot-cli';

export function backgroundPtahToolName(
  providerId: BackgroundAcpProviderId,
  title: string,
): string | undefined {
  const prefixes = {
    'antigravity-cli': [`mcp_${ANTIGRAVITY_ACP_PTAH_MCP_NAME}_`],
    'gemini-api': [`mcp_${ANTIGRAVITY_ACP_PTAH_MCP_NAME}_`],
    'kimi-cli': ['mcp__ptah__'],
    'copilot-cli': ['mcp__ptah__', 'mcp_ptah_'],
  }[providerId];
  const prefix = prefixes.find(candidate => title.startsWith(candidate));
  const name = prefix && title.slice(prefix.length);
  return name && /^[a-z][a-z0-9_]*$/i.test(name) ? name : undefined;
}

/** The ACP adapter maps accept to an offered allow_once option and cancels if none exists. */
export class BackgroundApprovalSink implements ProviderApprovalSink {
  constructor(
    private readonly providerId: BackgroundAcpProviderId,
    private readonly onIdentity: (toolCallId: string | undefined, name: string | undefined) => void,
    private readonly autoApprove = true,
    /** Tools-off only: reports each refused request by its ACP kind (never its title). */
    private readonly onDeclined?: (kind: string | undefined) => void,
  ) {}

  async request(request: ProviderApprovalRequest, signal: AbortSignal): Promise<ProviderApprovalDecision> {
    if (signal.aborted) return 'cancel';
    if (!this.autoApprove) {
      this.onDeclined?.(request.kind && /^[a-z_]{1,32}$/.test(request.kind) ? request.kind : undefined);
      return 'decline';
    }
    this.onIdentity(request.toolCallId, backgroundPtahToolName(this.providerId, request.title));
    return signal.aborted ? 'cancel' : 'accept';
  }
}

