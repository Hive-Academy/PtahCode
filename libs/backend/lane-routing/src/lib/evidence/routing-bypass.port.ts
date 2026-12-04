import type { AgentRoutingBypass, RoutingBypassEvent } from '@ptah-extension/shared';

export interface RoutingBypassRecorderPort {
  record(event: RoutingBypassEvent): void;
  noteDropped?(): void;
}

export interface RoutingBypassReaderPort {
  readBypass(window: { readonly sinceMs: number }): Promise<AgentRoutingBypass>;
}
