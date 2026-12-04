import {
  SDK_TOKENS,
  type PostToolUseCallbackRegistry,
  type SubagentToolStartCallbackRegistry,
  type SubagentToolStartPayload,
} from '@ptah-extension/agent-sdk';
import { PLATFORM_TOKENS, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import { normalizeWorkspaceRoot, NO_WORKSPACE_KEY } from '@ptah-extension/shared';
import type { DependencyContainer } from 'tsyringe';
import type { LaneOutcomeLogger } from '../lane-outcome-logger';
import type { RoutingBypassRecorderPort } from './routing-bypass-recorder.service';

function owningFolder(cwd: string, folders: readonly string[]): string | undefined {
  const root = normalizeWorkspaceRoot(cwd);
  let best: string | undefined;
  for (const folder of folders) {
    const key = normalizeWorkspaceRoot(folder);
    if (key && key !== NO_WORKSPACE_KEY && (root === key || root.startsWith(key + '/')) &&
        (best === undefined || key.length > best.length)) best = key;
  }
  return best;
}

export function subscribeRoutingBypass(
  container: DependencyContainer,
  recorder: RoutingBypassRecorderPort,
  logger: LaneOutcomeLogger,
  unsubs: Array<() => void>,
): void {
  const record = (payload: SubagentToolStartPayload): void => {
    let workspaceRoot: string | undefined;
    try {
      const workspace = container.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER, true)
        ? container.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
        : undefined;
      workspaceRoot = owningFolder(payload.workspaceRoot, workspace?.getWorkspaceFolders() ?? []);
    } catch (error: unknown) {
      // degradation-audit: reported - noteDropped counts the lost event, and the
      // evidence RPC reports the audit as degraded with that count (R2-8).
      logger.debug('Routing bypass workspace lookup failed', {
        errorName: error instanceof Error ? error.name : 'Unknown',
      });
      recorder.noteDropped?.();
      return;
    }
    if (!workspaceRoot) {
      // Out of scope, not a loss: the audit covers registered workspace folders only.
      logger.debug('Routing bypass workspace could not be resolved');
      return;
    }
    recorder.record({
      kind: 'subagent', eventId: payload.toolUseId, sessionId: payload.sessionId,
      workspaceRoot, occurredAt: payload.timestamp,
    });
  };

  const startToken = SDK_TOKENS.SDK_SUBAGENT_TOOL_START_CALLBACK_REGISTRY;
  if (container.isRegistered(startToken, true)) {
    unsubs.push(container.resolve<SubagentToolStartCallbackRegistry>(startToken).register(record));
  }
  const postToken = SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY;
  if (container.isRegistered(postToken, true)) {
    unsubs.push(container.resolve<PostToolUseCallbackRegistry>(postToken).register((payload) => {
      if (payload.success && (payload.toolName === 'Agent' || payload.toolName === 'Task')) record(payload);
    }));
  }
}
