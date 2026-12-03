import type { DependencyContainer } from 'tsyringe';
import {
  createBackgroundMcpAttachment,
  ptahMcpServerUrl,
  type BackgroundMcpAttachmentFactory,
} from '@ptah-extension/cli-agent-runtime';
import {
  PLATFORM_TOKENS,
  type IMcpCallerCredentials,
  type IMcpServerStatus,
} from '@ptah-extension/platform-core';

const BACKGROUND_MCP_TTL_MS = 4 * 60 * 60 * 1000;

export function createElectronBackgroundMcpAttachmentFactory(
  container: DependencyContainer,
): BackgroundMcpAttachmentFactory {
  return {
    async acquire({ jobId, workspaceRoot, signal }) {
      if (signal.aborted) throw new Error('Background Ptah MCP acquisition cancelled');
      try {
        const port = container
          .resolve<IMcpServerStatus>(PLATFORM_TOKENS.MCP_SERVER_STATUS)
          .getPort();
        if (port === null) return null;
        if (!jobId.trim() || !workspaceRoot.trim()) throw new Error('Missing MCP scope');

        const url = ptahMcpServerUrl(port, workspaceRoot, jobId);
        const credentials = container.resolve<IMcpCallerCredentials>(
          PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
        );
        const bearer = credentials.issue(
          {
            kind: 'agent',
            agentId: jobId,
            workspaceRoot,
            // Setup analysis calls execute_code, which requires privileged MCP access.
            capability: 'privileged',
          },
          jobId,
          BACKGROUND_MCP_TTL_MS,
        );
        return createBackgroundMcpAttachment(url, bearer, () => credentials.revokeSubject(jobId));
      } catch {
        throw new Error('Failed to issue the background Ptah MCP credential');
      }
    },
  };
}
