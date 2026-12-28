import type {
  BotConversation,
  BotRolloverOutcome,
  BotRun,
  BotTranscriptEntry,
} from '@ptah-extension/shared';

export interface BotRolloverNotice {
  readonly outcome: BotRolloverOutcome;
  readonly message: string;
}

export const HISTORY_PAGE_SIZE = 25;
export const ACTIVE_POLL_INTERVAL_MS = 2_000;
export const IDLE_POLL_INTERVAL_MS = 5_000;

export function mergeRunsNewestFirst(
  existing: readonly BotRun[],
  incoming: readonly BotRun[],
): BotRun[] {
  const byId = new Map<string, BotRun>();
  for (const run of existing) byId.set(run.id, run);
  for (const run of incoming) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => b.sequence - a.sequence);
}

export function mergeTranscriptEntries(
  existing: ReadonlyMap<string, readonly BotTranscriptEntry[]>,
  incoming: readonly BotTranscriptEntry[],
): ReadonlyMap<string, readonly BotTranscriptEntry[]> {
  if (incoming.length === 0) return existing;
  const grouped = new Map<string, BotTranscriptEntry[]>();
  for (const entry of incoming) {
    let bucket = grouped.get(entry.runId);
    if (!bucket) {
      bucket = [];
      grouped.set(entry.runId, bucket);
    }
    bucket.push(entry);
  }
  const next = new Map(existing);
  for (const [runId, entries] of grouped) {
    next.set(runId, entries);
  }
  return next;
}

export function buildAssistantRepliesByRunId(
  transcriptByRunId: ReadonlyMap<string, readonly BotTranscriptEntry[]>,
): ReadonlyMap<string, string> {
  const replies = new Map<string, string>();
  for (const [runId, entries] of transcriptByRunId) {
    const assistantParts = entries
      .filter(
        (entry) => entry.role === 'assistant' && entry.text.trim().length > 0,
      )
      .map((entry) => entry.text);
    if (assistantParts.length > 0) {
      replies.set(runId, assistantParts.join('\n\n'));
    }
  }
  return replies;
}

export function computeRunsSignature(runs: readonly BotRun[]): string {
  return runs
    .slice(0, HISTORY_PAGE_SIZE)
    .map((run) => `${run.id}:${run.state}`)
    .join('|');
}

export function resolveConversationPollMode(
  botId: string | null,
  workspaceRoot: string | null,
  conversation: BotConversation | null,
  rollingOver: boolean,
): 'none' | 'active' | 'idle' {
  if (!botId || !workspaceRoot || !conversation) {
    return 'none';
  }
  if (
    rollingOver ||
    conversation.phase === 'working' ||
    conversation.phase === 'rolling-over'
  ) {
    return 'active';
  }
  return 'idle';
}
