import type {
  AgentSessionCloseTabTarget,
  ChildTabCloseResult,
} from '@ptah-extension/shared';

export type ChildTabCloseOutcome =
  | ChildTabCloseResult
  | { readonly tabId: string; readonly outcome: 'unavailable' };

export interface ChildTabCloser {
  closeTabs(
    tabs: readonly AgentSessionCloseTabTarget[],
  ): Promise<readonly ChildTabCloseOutcome[]>;
}
