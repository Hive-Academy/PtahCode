import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  MESSAGE_TYPES,
  type AgentSessionCloseTabsPayload,
  type AgentSessionCloseTabTarget,
  type ChildTabCloseResult,
} from '@ptah-extension/shared';
import type { ChildTabCloser } from '@ptah-extension/cli-agent-runtime';

type ChildTabCloseOutcome = Awaited<
  ReturnType<ChildTabCloser['closeTabs']>
>[number];

const priority = { unavailable: 0, 'not-open': 1, skipped: 2, closed: 3 };

function rank(item: ChildTabCloseOutcome): number {
  if (item.outcome === 'skipped') {
    if (item.reason === 'safe-to-close') return 1.25;
    if (item.reason === 'live-turn') return 1.5;
  }
  return priority[item.outcome];
}

interface BroadcastHost {
  getActiveWebviews(): readonly string[];
  broadcastMessage(type: string, payload: unknown): Promise<void>;
}

export const MAX_CHILD_TAB_RESULTS = 50;

@injectable()
export class ChildTabCloseCoordinator implements ChildTabCloser {
  private readonly pending = new Map<
    string,
    (results: readonly ChildTabCloseResult[]) => void
  >();
  timeoutMs = 10_000;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.WEBVIEW_MANAGER) private readonly broadcaster: BroadcastHost,
  ) {}

  async closeTabs(
    tabs: readonly AgentSessionCloseTabTarget[],
  ): Promise<readonly ChildTabCloseOutcome[]> {
    const batches = [];
    // Clearing all children can exceed the RPC result limit.
    for (let i = 0; i < tabs.length; i += MAX_CHILD_TAB_RESULTS) {
      batches.push(this.closeBatch(tabs.slice(i, i + MAX_CHILD_TAB_RESULTS)));
    }
    return (await Promise.all(batches)).flat();
  }

  complete(
    requestId: string,
    results: readonly ChildTabCloseResult[],
  ): boolean {
    const accept = this.pending.get(requestId);
    if (!accept) return false;
    accept(results);
    return true;
  }

  private closeBatch(
    tabs: readonly AgentSessionCloseTabTarget[],
  ): Promise<ChildTabCloseOutcome[]> {
    const requestId = randomUUID();
    const results = new Map<string, ChildTabCloseOutcome>(
      tabs.map(({ tabId }) => [tabId, { tabId, outcome: 'unavailable' }]),
    );
    const expected = this.broadcaster.getActiveWebviews().length;
    if (!expected) return Promise.resolve([...results.values()]);

    return new Promise((resolve) => {
      let replies = 0;
      const confirmations = new Map<string, number>();
      const finish = () => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        for (const tab of tabs) {
          if (
            'checkSessionId' in tab &&
            confirmations.get(tab.tabId) !== expected
          )
            results.set(tab.tabId, {
              tabId: tab.tabId,
              outcome: 'unavailable',
            });
        }
        resolve([...results.values()]);
      };
      const timer = setTimeout(finish, this.timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, (reply) => {
        for (const id of new Set(reply.map((item) => item.tabId)))
          confirmations.set(id, (confirmations.get(id) ?? 0) + 1);
        for (const item of reply) {
          const previous = results.get(item.tabId);
          if (previous && rank(item) > rank(previous)) {
            results.set(item.tabId, item);
          }
        }
        replies++;
        if (
          replies >= expected ||
          [...results.values()].every((item) => item.outcome === 'closed')
        ) {
          finish();
        }
      });

      const payload: AgentSessionCloseTabsPayload = { requestId, tabs };
      void this.broadcast(payload).catch((error: unknown) => {
        // degradation-audit: reported - clear succeeded even if the renderer is unavailable.
        if (!this.pending.has(requestId)) return;
        this.logger.error(
          'Failed to request child tab closure',
          error instanceof Error ? error : new Error(String(error)),
        );
        finish();
      });
    });
  }

  private async broadcast(
    payload: AgentSessionCloseTabsPayload,
  ): Promise<void> {
    await this.broadcaster.broadcastMessage(
      MESSAGE_TYPES.AGENT_SESSION_CLOSE_TABS,
      payload,
    );
  }
}
