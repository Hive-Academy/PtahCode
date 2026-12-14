import type { UsageSourceStatus } from '@ptah-extension/shared';

export interface UsageContribution {
  readonly key: string;
  readonly timestampMs: number;
  /** File modification time used for reporting when the prompt had no timestamp. */
  readonly timestampFromFile?: true;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputUncachedTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reportedCostUsd?: number;
  readonly requestCount?: number;
  readonly sourceId: string;
  /** Opaque non-secret account reference. An absent value means 'ambient'. */
  readonly accountRef?: string;
  readonly sessionId?: string;
  readonly nativePromptId?: string;
  /** Kimi's last turn usage record can precede its disk completion marker. */
  readonly kimiUsageRecordedAtMs?: number;
  readonly sessionTitle?: string;
  readonly subagentId?: string;
  readonly modelProviderId?: string;
  readonly workspaceRoot?: string;
}

export interface UsageSourceResult {
  readonly contributions: readonly UsageContribution[];
  readonly status: UsageSourceStatus;
}

export interface UsageSource {
  read(workspacePath: string, since: number, until: number, signal?: AbortSignal): Promise<UsageSourceResult>;
}
