import type {
  BackgroundRunOwner,
  BackgroundRunRequest,
} from '@ptah-extension/agent-sdk';
import type { CodexMcpSecrets } from '@ptah-extension/codex-runtime';
import type { ProviderMcpAttachment } from '@ptah-extension/provider-session-contracts';
import { CODEX_LANE_PTAH_AUTH_REFERENCE } from '../cli-agents/cli-adapters/codex/codex-lane-profile';

export const CODEX_BACKGROUND_PTAH_AUTH_REFERENCE = CODEX_LANE_PTAH_AUTH_REFERENCE;

export interface BackgroundMcpAttachment {
  readonly serverName: 'ptah';
  readonly url: string;
  readonly bearer: string;
  /** Revoke the job's credential. Repeated calls must share the same settlement. */
  release(): Promise<void>;
}

export interface BackgroundMcpAttachmentFactory {
  /** Issue a credential scoped to this job and workspace. Null means MCP is unavailable. */
  acquire(input: {
    readonly jobId: string;
    readonly workspaceRoot: string;
    readonly signal: AbortSignal;
  }): Promise<BackgroundMcpAttachment | null>;
}

/** Wrap the scoped issuer's credential and revocation for Electron composition. */
export function createBackgroundMcpAttachment(
  url: string,
  bearer: string,
  revoke: () => void | Promise<void>,
): BackgroundMcpAttachment {
  let released: Promise<void> | undefined;
  const attachment: BackgroundMcpAttachment = {
    serverName: 'ptah',
    url,
    bearer,
    release() {
      released ??= Promise.resolve().then(revoke).catch(() => {
        throw new Error('Failed to revoke the background Ptah MCP credential');
      });
      return released;
    },
  };
  return Object.freeze(Object.defineProperty(attachment, 'bearer', { enumerable: false }));
}

/** Adopt inside the tracked acquisition so a handle arriving after abort is also released. */
export async function acquireBackgroundMcpAttachment(
  request: Pick<BackgroundRunRequest, 'workspaceRoot' | 'ptahMcp'>,
  owner: BackgroundRunOwner,
  factory: BackgroundMcpAttachmentFactory,
): Promise<BackgroundMcpAttachment | null> {
  if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled' });
  if (request.ptahMcp === 'off') return null;

  const attachment = await owner.trackAcquisition(async (signal) => {
    try {
      const acquired = await factory.acquire({
        jobId: owner.jobId,
        workspaceRoot: request.workspaceRoot,
        signal,
      });
      return acquired && owner.adopt(acquired, (handle) => handle.release());
    } catch {
      // degradation-audit: reported - a required attachment that is null fails the job
      // below; an optional one runs without the Ptah MCP server.
      return null;
    }
  });

  if (owner.signal.aborted) throw owner.classify({ cause: 'cancelled' });
  if (attachment === null && request.ptahMcp === 'required') {
    throw owner.classify({
      cause: 'unreachable',
      stage: 'acquire',
      code: 'ptah-mcp-unavailable',
    });
  }
  return attachment;
}

function attachmentBearer(attachment: BackgroundMcpAttachment): string {
  const { bearer } = attachment;
  if (!bearer || /[^\x21-\x7e]/.test(bearer)) {
    throw new Error('Invalid background Ptah MCP credential');
  }
  return bearer;
}

/** Wire payload for ACP session/new. Pass it directly to the runtime. */
export function toAcpAttachment(attachment: BackgroundMcpAttachment): ProviderMcpAttachment {
  return {
    name: attachment.serverName,
    url: attachment.url,
    headers: [{ name: 'Authorization', value: `Bearer ${attachmentBearer(attachment)}` }],
  };
}

/** Credentials for Codex open. Use the matching auth reference in the Ptah profile entry. */
export function toCodexMcpSecrets(attachment: BackgroundMcpAttachment): CodexMcpSecrets {
  return new Map([[CODEX_BACKGROUND_PTAH_AUTH_REFERENCE, attachmentBearer(attachment)]]);
}
