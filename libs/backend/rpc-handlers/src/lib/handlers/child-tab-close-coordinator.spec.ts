import 'reflect-metadata';
import {
  MESSAGE_TYPES,
  type AgentSessionCloseTabsPayload,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { ChildTabCloseCoordinator } from './child-tab-close-coordinator';

const tabs = [
  { tabId: 'a', sessionId: 'sdk-a' },
  { tabId: 'b', sessionId: null },
];
const missing = tabs.map(({ tabId }) => ({
  tabId,
  outcome: 'not-open' as const,
}));
const unavailable = tabs.map(({ tabId }) => ({
  tabId,
  outcome: 'unavailable' as const,
}));

function harness(views = 1) {
  const logger = { error: jest.fn() } as unknown as Logger;
  const broadcastMessage = jest
    .fn<Promise<void>, [string, AgentSessionCloseTabsPayload]>()
    .mockResolvedValue(undefined);
  const coordinator = new ChildTabCloseCoordinator(logger, {
    getActiveWebviews: () => Array.from({ length: views }, (_, i) => String(i)),
    broadcastMessage,
  });
  return {
    coordinator,
    broadcastMessage,
    request: (index = 0) => broadcastMessage.mock.calls[index][1],
  };
}

describe('ChildTabCloseCoordinator', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps a blocker from another window during preflight', async () => {
    const h = harness(2);
    const pending = h.coordinator.closeTabs([
      { tabId: 'a', checkSessionId: 'sdk-a' },
    ]);
    const { requestId } = h.request();
    h.coordinator.complete(requestId, [
      { tabId: 'a', outcome: 'skipped', reason: 'safe-to-close' },
    ]);
    const draft = {
      tabId: 'a',
      outcome: 'skipped',
      reason: 'unsent-input',
    } as const;
    h.coordinator.complete(requestId, [draft]);
    await expect(pending).resolves.toEqual([draft]);
  });
  it('merges replies by tab and finishes early when all tabs are closed', async () => {
    const h = harness(3);
    const pending = h.coordinator.closeTabs(tabs);
    const { requestId } = h.request();
    expect(h.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.AGENT_SESSION_CLOSE_TABS,
      { requestId, tabs },
    );
    expect(
      h.coordinator.complete(requestId, [
        { tabId: 'a', outcome: 'skipped', reason: 'live-turn' },
        { tabId: 'foreign', outcome: 'closed' },
        missing[1],
      ]),
    ).toBe(true);
    const closed = { tabId: 'a', outcome: 'closed' } as const;
    const closedB = { tabId: 'b', outcome: 'closed' } as const;
    expect(h.coordinator.complete(requestId, [closedB, closed])).toBe(true);
    expect(h.coordinator.complete(requestId, missing)).toBe(false);
    await expect(pending).resolves.toEqual([closed, closedB]);
  });

  it('accepts a later close after the first webview skips every tab', async () => {
    const h = harness(2);
    const pending = h.coordinator.closeTabs(tabs);
    const { requestId } = h.request();
    const kept = {
      tabId: 'b',
      outcome: 'skipped',
      reason: 'unsent-input',
    } as const;
    expect(
      h.coordinator.complete(requestId, [
        { tabId: 'a', outcome: 'skipped', reason: 'live-turn' },
        kept,
      ]),
    ).toBe(true);
    const closed = { tabId: 'a', outcome: 'closed' } as const;
    expect(h.coordinator.complete(requestId, [closed, missing[1]])).toBe(true);
    await expect(pending).resolves.toEqual([closed, kept]);
  });

  it('waits for the last webview when a tab is absent', async () => {
    const h = harness(2);
    const pending = h.coordinator.closeTabs(tabs);
    const { requestId } = h.request();
    h.coordinator.complete(requestId, missing);
    const closed = { tabId: 'a', outcome: 'closed' } as const;
    expect(h.coordinator.complete(requestId, [closed])).toBe(true);
    await expect(pending).resolves.toEqual([closed, missing[1]]);
  });

  it('reports unavailable when no renderer replies before timeout', async () => {
    jest.useFakeTimers();
    const h = harness();
    const pending = h.coordinator.closeTabs(tabs);
    jest.advanceTimersByTime(h.coordinator.timeoutMs);
    await expect(pending).resolves.toEqual(unavailable);
  });

  it('reports not-open only for the tab the renderer confirmed', async () => {
    const h = harness();
    const pending = h.coordinator.closeTabs(tabs);
    h.coordinator.complete(h.request().requestId, [missing[0]]);
    await expect(pending).resolves.toEqual([missing[0], unavailable[1]]);
  });

  it('preserves partial results on timeout and rejects late replies', async () => {
    jest.useFakeTimers();
    const h = harness(2);
    h.coordinator.timeoutMs = 25;
    const pending = h.coordinator.closeTabs(tabs);
    const { requestId } = h.request();
    const closed = { tabId: 'b', outcome: 'closed' } as const;
    h.coordinator.complete(requestId, [closed]);
    jest.advanceTimersByTime(25);
    expect(h.coordinator.complete(requestId, missing)).toBe(false);
    await expect(pending).resolves.toEqual([unavailable[0], closed]);
  });

  it('returns immediately without active webviews', async () => {
    const h = harness(0);
    await expect(h.coordinator.closeTabs(tabs)).resolves.toEqual(unavailable);
    expect(h.broadcastMessage).not.toHaveBeenCalled();
  });

  it.each(['throw', 'reject'])(
    'reports every tab unavailable on broadcast %s',
    async (mode) => {
      const h = harness();
      h.broadcastMessage.mockImplementation(() => {
        if (mode === 'throw') throw new Error('offline');
        return Promise.reject(new Error('offline'));
      });
      await expect(h.coordinator.closeTabs(tabs)).resolves.toEqual(unavailable);
      expect(h.coordinator.complete(h.request().requestId, [])).toBe(false);
    },
  );

  it('preserves a close through a later skip and broadcast failure', async () => {
    const h = harness(3);
    h.broadcastMessage.mockRejectedValue(new Error('offline'));
    const pending = h.coordinator.closeTabs(tabs);
    const { requestId } = h.request();
    const closed = { tabId: 'a', outcome: 'closed' } as const;
    h.coordinator.complete(requestId, [closed]);
    h.coordinator.complete(requestId, [
      { tabId: 'a', outcome: 'skipped', reason: 'live-turn' },
    ]);
    await expect(pending).resolves.toEqual([closed, unavailable[1]]);
  });

  it('batches clear-all requests within the RPC limit and preserves order', async () => {
    const h = harness();
    const targets = Array.from({ length: 51 }, (_, i) => ({
      tabId: String(i),
      sessionId: null,
    }));
    const pending = h.coordinator.closeTabs(targets);
    expect(h.request().tabs).toHaveLength(50);
    expect(h.request(1).tabs).toEqual(targets.slice(50));
    h.coordinator.complete(h.request(1).requestId, []);
    h.coordinator.complete(h.request().requestId, []);
    await expect(pending).resolves.toEqual(
      targets.map(({ tabId }) => ({ tabId, outcome: 'unavailable' })),
    );
  });
});
