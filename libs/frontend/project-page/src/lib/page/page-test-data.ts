import { signal, type Provider, type WritableSignal } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { ProjectState } from '@ptah-extension/shared';

/** Plain data and providers for the page specs. No jest globals: the lib build compiles this file. */

export interface FakeTab {
  id: string;
  status: string;
  lastActivityAt: number;
  workflow: string;
  messages: unknown[];
}

export function fakeTab(over: Partial<FakeTab> = {}): FakeTab {
  return {
    id: 'tab-1',
    status: 'loaded',
    lastActivityAt: Date.now() + 1_000_000,
    workflow: 'harness-new-project',
    messages: [],
    ...over,
  };
}

export type PullAnswer =
  | { kind: 'state'; state: ProjectState }
  | { kind: 'missing' }
  | { kind: 'failed' };

export function rpcResponse(answer: PullAnswer) {
  if (answer.kind === 'failed') {
    return { isSuccess: () => false, error: 'offline', data: undefined };
  }
  const result =
    answer.kind === 'missing'
      ? { kind: 'missing' }
      : { kind: 'ok', state: answer.state };
  return { isSuccess: () => true, data: { success: true, result }, error: undefined };
}

/** The host and the tabs, so the real store and outbox can run under the page. */
export function pageTestProviders(
  tab: WritableSignal<FakeTab | null>,
  call: (method: string, params: unknown) => unknown,
  workspacePath: string | null = '/work/app',
): Provider[] {
  return [
    { provide: ClaudeRpcService, useValue: { call } },
    {
      provide: TabManagerService,
      useValue: {
        tabs: signal<unknown[]>([]).asReadonly(),
        findTabByIdAcrossWorkspaces: () => {
          const current = tab();
          return current ? { tab: current, workspacePath } : null;
        },
      },
    },
  ];
}
