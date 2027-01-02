import type {
  IFileSystemProvider,
  IPlatformInfo,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { isUnsafeWorkspacePath } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

import { isAuthorizedWorkspace } from '../../utils/workspace-authorization';

interface ResumeWorkingDirectoryOptions {
  readonly persistedPath: string | undefined;
  readonly fallbackPath: string;
  readonly sessionId: string;
  readonly workspaceProvider: IWorkspaceProvider;
  readonly fileSystemProvider: IFileSystemProvider;
  readonly platformInfo: IPlatformInfo;
  readonly logger: Pick<Logger, 'warn'>;
}

const warnedMissingPaths = new Set<string>();

/**
 * The directory whose Claude transcripts belong to the session: the persisted
 * path when it is safe and authorized, otherwise the fallback. The SDK keeps
 * a worktree session's JSONL under the escaped worktree path after the
 * worktree folder is removed, so a missing folder is not a fallback here.
 */
export function resolveTranscriptWorkingDirectory({
  persistedPath,
  fallbackPath,
  sessionId,
  workspaceProvider,
  platformInfo,
  logger,
}: Omit<ResumeWorkingDirectoryOptions, 'fileSystemProvider'>): string {
  if (!persistedPath) return fallbackPath;
  if (!isAuthorizedWorkspace(persistedPath, workspaceProvider)) {
    logger.warn(
      '[RPC] chat:resume - persisted working directory is not authorized; using fallback',
      { sessionId, persistedPath, fallbackPath },
    );
    return fallbackPath;
  }
  const safety = isUnsafeWorkspacePath(persistedPath, platformInfo);
  if (!safety.ok) {
    logger.warn(
      '[RPC] chat:resume - persisted working directory is unsafe; using fallback',
      { sessionId, persistedPath, fallbackPath, reason: safety.reason },
    );
    return fallbackPath;
  }
  return persistedPath;
}

/**
 * Resolve the SDK cwd from metadata only when it remains a safe, authorized,
 * existing path. Otherwise the caller's authorized workspace is the resume
 * location.
 */
export async function resolveResumeWorkingDirectory(
  options: ResumeWorkingDirectoryOptions,
): Promise<string> {
  const { fallbackPath, sessionId, fileSystemProvider, logger } = options;
  const persistedPath = resolveTranscriptWorkingDirectory(options);
  if (persistedPath === fallbackPath) return fallbackPath;
  try {
    if (await fileSystemProvider.exists(persistedPath)) {
      warnedMissingPaths.delete(persistedPath);
      return persistedPath;
    }
  } catch (error: unknown) {
    logger.warn(
      '[RPC] chat:resume - persisted working directory could not be checked; using fallback',
      error instanceof Error ? error : new Error(String(error)),
    );
    return fallbackPath;
  }
  if (!warnedMissingPaths.has(persistedPath)) {
    warnedMissingPaths.add(persistedPath);
    logger.warn(
      '[RPC] chat:resume - persisted working directory no longer exists; using fallback',
      { sessionId, persistedPath, fallbackPath },
    );
  }
  return fallbackPath;
}
