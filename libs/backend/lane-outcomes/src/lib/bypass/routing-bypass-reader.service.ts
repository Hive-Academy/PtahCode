import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { normalizeWorkspaceRoot, NO_WORKSPACE_KEY, type AgentRoutingBypass } from '@ptah-extension/shared';
import type { RoutingBypassRecorder } from './routing-bypass-recorder.service';
import type { SqliteRoutingBypassStore } from './sqlite-routing-bypass.store';

export class WorkspaceUnresolved extends Error {
  constructor() {
    super('Routing bypass workspace could not be resolved');
    this.name = 'WorkspaceUnresolved';
  }
}

export interface RoutingBypassReaderPort {
  readBypass(window: { readonly sinceMs: number }): Promise<AgentRoutingBypass>;
}

export class RoutingBypassReader implements RoutingBypassReaderPort {
  constructor(
    private readonly store: Pick<SqliteRoutingBypassStore, 'aggregate'>,
    private readonly recorder: Pick<RoutingBypassRecorder, 'status'>,
    private readonly workspace?: Pick<IWorkspaceProvider, 'getWorkspaceRoot'>,
  ) {}

  async readBypass(window: { readonly sinceMs: number }): Promise<AgentRoutingBypass> {
    const workspaceRoot = normalizeWorkspaceRoot(this.workspace?.getWorkspaceRoot());
    if (!workspaceRoot || workspaceRoot === NO_WORKSPACE_KEY) throw new WorkspaceUnresolved();
    const result = await this.store.aggregate({ ...window, workspaceRoot });
    return { ...result, ...this.recorder.status() };
  }
}
