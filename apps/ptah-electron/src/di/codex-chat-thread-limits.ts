import type { DependencyContainer } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  type CodexChatAdapterPorts,
  type CompactionConfigProvider,
  type DelegateFirstService,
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
  // A tab can show another session later, so a resume goes by the session id.
  const id = sessionId ?? tabId;
  if (id === undefined) return false;
  // Each start records its kind here first. For a new session that record is
  // newer than a child record that an earlier session left under the tab id.
  const started = container.isRegistered(
    SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE,
    true,
  )
    ? container
        .resolve<DelegateFirstService>(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE)
        .sessionState(sessionId === undefined ? { tabId: id } : { sessionId })
    : undefined;
  if (started?.kind === 'child') return true;
  if (started && sessionId === undefined) return false;
  if (
    container.isRegistered(SessionChildRegistry, true) &&
    container.resolve(SessionChildRegistry).isChild(id)
  )
    return true;
  if (
    container.isRegistered(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, true) &&
    container
      .resolve<ISessionSpawner>(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER)
      .isChildSession(id)
  )
    return true;
  if (sessionId === undefined) return false;
  // After a restart only the stored record still says that it is a child.
  const stored = await readMetadata(sessionId);
  return stored?.isChildSession === true || stored?.childLimit !== undefined;
}

/** Adds the limits to each prepared open of the chat adapter. */
export function withCodexChatThreadLimits(
  profile: CodexChatAdapterPorts['profile'],
  deps: Pick<CodexChatThreadLimitsInput, 'container' | 'readMetadata'> & {
    readonly logger: Pick<Logger, 'info'>;
  },
): CodexChatAdapterPorts['profile'] {
  const { logger, ...input } = deps;
  return async (config, sessionId) => {
    const { tabId } = config;
    // Before the profile: a failure here must not strand its credential.
    const threadLimits = await resolveCodexChatThreadLimits({
      ...input,
      tabId,
      sessionId,
    });
    logger.info('Codex thread limits', { tabId, sessionId, ...threadLimits });
    return { ...(await profile(config, sessionId)), threadLimits };
  };
}
