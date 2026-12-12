import type { Locator } from '@playwright/test';
import type { UiDriver } from '../support/ui-driver';

export const workspace = 'C:\\demo-workspace';
const rootId = 'e7cb51bd-9572-48bb-93b9-8520bf326000';

// Equal base titles trigger the real disambiguation chips, Review #1234 and Review #5678.
const tabs = [
  {
    id: '1234',
    name: 'Review',
    provider: 'codex-cli',
    status: 'fresh',
    state: 'starting',
  },
  {
    id: '2345',
    name: 'Approve rollout',
    provider: 'anthropic',
    status: 'awaiting-background',
    state: 'awaiting input',
  },
  {
    id: '3456',
    name: 'Cross-platform accessibility audit',
    provider: 'cursor',
    status: 'loaded',
    state: 'idle',
  },
  {
    id: '5678',
    name: 'Review',
    provider: 'copilot',
    status: 'draft',
    state: 'queued',
  },
].map((row) => ({
  ...row,
  tabId: '1532a124-b4cb-4b43-b7bc-2b488bb4' + row.id,
  sessionId: 'c7491b80-df60-4ffc-8c0c-d150ae4e' + row.id,
}));

const agents = [
  {
    id: 'compile',
    name: 'Build artifacts',
    provider: 'openrouter',
    status: 'running',
    state: 'running',
  },
  {
    id: 'docs',
    name: 'Release notes',
    provider: 'openai',
    status: 'completed',
    state: 'completed',
  },
  {
    id: 'tests',
    name: 'Smoke tests',
    provider: 'grok',
    status: 'failed',
    state: 'failed',
  },
  {
    id: 'deploy',
    name: 'Deploy preview',
    provider: 'ollama',
    status: 'stopped',
    state: 'cancelled',
  },
  {
    id: 'metrics',
    name: 'Collect metrics',
    provider: 'kimi',
    status: 'starting',
    state: 'unknown',
  },
] as const;

export const children = [
  ...tabs.map((row) => ({ ...row, nodeId: 'child:' + row.sessionId })),
  ...agents.map((row) => ({ ...row, nodeId: 'cli:' + row.id })),
];

// The development renderer exposes ng.getComponent (also used by support/axe).
// Use the tab manager's normal adoption path so names survive the projection.
// Persisted-only sessions are all labelled "Child session".
interface CommandPage {
  page: {
    store: { markedTabId(): string | null };
    tabs: {
      activeWorkspacePath: string;
      attachSession(id: string, session: string): void;
      setSessionProvider(id: string, session: string, provider: string): void;
      setStatus(id: string, status: string): void;
      adoptAgentSessionTab(
        payload: Record<string, unknown>,
        mode: 'late',
      ): string;
    };
  };
}

export async function seedNodes(center: Locator, ui: UiDriver): Promise<void> {
  const now = Date.now();
  await center.evaluate(
    (host, seed) => {
      const { ng } = window as unknown as {
        ng?: { getComponent(element: Element): CommandPage };
      };
      if (!ng)
        throw new Error('Use copy-renderer-dev for Angular component access');
      const { store, tabs } = ng.getComponent(host).page;
      const parentTabId = store.markedTabId();
      if (!parentTabId) throw new Error('Command Center has no root tab');
      tabs.attachSession(parentTabId, seed.rootId);
      tabs.setSessionProvider(parentTabId, seed.rootId, 'claude-cli');
      tabs.setStatus(parentTabId, 'loaded');
      for (const child of seed.tabs) {
        const { tabId, sessionId } = child;
        const result = tabs.adoptAgentSessionTab(
          {
            tabId,
            sessionId,
            parentTabId,
            parentSessionId: seed.rootId,
            label: child.name,
            displayPrompt: child.name,
            startedAt: seed.now,
            workspaceRoot: tabs.activeWorkspacePath,
            worktreePath: tabs.activeWorkspacePath,
            branch: child.id,
          },
          'late',
        );
        if (result !== 'adopted') throw new Error(child.name + ': ' + result);
        tabs.setSessionProvider(tabId, sessionId, child.provider);
        tabs.setStatus(tabId, child.status);
      }
    },
    { tabs, rootId, now },
  );

  for (const agent of agents) {
    const payload = {
      agentId: agent.id,
      displayName: agent.name,
      task: agent.name,
      parentSessionId: rootId,
      workingDirectory: workspace,
      cli: 'ptah-cli',
      ptahCliId: agent.provider,
      startedAt: new Date(now - 90_000).toISOString(),
      status: agent.status === 'starting' ? 'starting' : 'running',
    };
    await ui.pushEvent({ type: 'agent-monitor:spawned', payload });
    if (agent.status !== 'running' && agent.status !== 'starting') {
      await ui.pushEvent({
        type: 'agent-monitor:exited',
        payload: {
          ...payload,
          status: agent.status,
          completedAt: new Date(now - 30_000).toISOString(),
        },
      });
    }
  }
}
