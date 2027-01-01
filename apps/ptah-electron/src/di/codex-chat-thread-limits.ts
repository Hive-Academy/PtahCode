import type { DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type CompactionConfigProvider,
  type SessionMetadata,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
  type ISessionSpawner,
} from '@ptah-extension/cli-agent-runtime';
import {
  CODEX_DEFAULT_AUTO_COMPACT_TOKENS,
  type CodexThreadLimits,
} from '@ptah-extension/codex-runtime';

export interface CodexChatThreadLimitsInput {
  readonly container: DependencyContainer;
  /** Reads the stored record of a session; used for a resume only. */
  readonly readMetadata: (
    sessionId: string,
  ) => Promise<Pick<SessionMetadata, 'childLimit' | 'isChildSession'> | null>;
  readonly tabId?: string;
  /** Set for a resume. */
  readonly sessionId?: string;
}

/**
 * The usage limits of one Codex chat or gateway open. Without them a thread
 * grows to the full context window of the model, and each request sends it all.
 * A child session gets no native sub-agents: each one starts as a full copy of
 * the history of the child. It can still start Ptah lanes. A top-level chat
 * keeps them, because the user works with it directly.
 */
export async function resolveCodexChatThreadLimits(
  input: CodexChatThreadLimitsInput,
): Promise<CodexThreadLimits> {
  const compaction = input.container
    .resolve<CompactionConfigProvider>(
      SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER,
    )
    .getConfig();
  return {
    toolOutputTokens: compaction.toolOutputBudgetTokens,
    ...(compaction.enabled
      ? {
          autoCompactTokens:
            compaction.contextTokenThreshold ??
            CODEX_DEFAULT_AUTO_COMPACT_TOKENS,
        }
      : {}),
    ...((await isChildSession(input)) ? { nativeSubagents: false } : {}),
  };
}

async function isChildSession({
  container,
  readMetadata,
  tabId,
  sessionId,
}: CodexChatThreadLimitsInput): Promise<boolean> {
  const ids = [tabId, sessionId].filter((id) => id !== undefined);
  if (container.isRegistered(SessionChildRegistry, true)) {
    const registry = container.resolve(SessionChildRegistry);
    if (ids.some((id) => registry.isChild(id))) return true;
  }
  if (container.isRegistered(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, true)) {
    const spawner = container.resolve<ISessionSpawner>(
      CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
    );
    if (ids.some((id) => spawner.isChildSession(id))) return true;
  }
  if (sessionId === undefined) return false;
  // After a restart only the stored record still says that it is a child.
  const stored = await readMetadata(sessionId);
  return stored?.isChildSession === true || stored?.childLimit !== undefined;
}
