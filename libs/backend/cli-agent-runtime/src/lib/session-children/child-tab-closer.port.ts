import type {
  AgentSessionCloseTabTarget,
  ChildTabCloseResult,
} from '@ptah-extension/shared';

export interface ChildTabCloser {
  closeTabs(
    tabs: readonly AgentSessionCloseTabTarget[],
  ): Promise<readonly ChildTabCloseResult[]>;
}
