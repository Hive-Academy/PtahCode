import type {
  BotMessageMode,
  BotResolvedConfig,
  BotRetention,
  BotRun,
  BotRunKind,
  BotRunSource,
  BotRunState,
  BotSessionLink,
} from '@ptah-extension/shared';
import { PERSISTENCE_TOKENS } from '../di/tokens';

/** Globally interned DI token for {@link BotRunRepository}. */
export const BOT_RUN_REPOSITORY = PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY;

export type BotRunTerminalSettleState = Extract<
  BotRunState,
  'completed' | 'failed' | 'stopped' | 'steered' | 'interrupted'
>;

export type BotRunRepositoryErrorCode =
  'conflict' | 'not-found' | 'invalid' | 'active-work' | 'rollover-in-progress';

export class BotRunRepositoryError extends Error {
  constructor(
    readonly code: BotRunRepositoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BotRunRepositoryError';
  }
}

export interface BotRolloverOwner {
  pid: number;
  startedAt: number;
}

export interface StoredBotConversation {
  id: string;
  botId: string;
  workspaceRoot: string;
  rolloverToken: string | null;
  rolloverStartedAt: number | null;
  rolloverOwnerPid: number | null;
  rolloverOwnerStartedAt: number | null;
  lastRolloverFailure: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface StoredBotSessionLink extends BotSessionLink {
  conversationId: string;
  handoffSummary: string | null;
}

export interface StoredBotRun extends BotRun {
  conversationId: string;
  linkId: string | null;
  botId: string;
  clientMessageId: string;
  trigger: 'manual';
  hostPid: number | null;
  hostStartedAt: number | null;
  steerPending?: boolean;
}

export interface BotConversationSnapshot {
  conversation: StoredBotConversation;
  activeLink: StoredBotSessionLink | null;
  candidateLink: StoredBotSessionLink | null;
  activeRun: StoredBotRun | null;
  queued: StoredBotRun[];
}

export interface OpenBotConversationInput {
  botId: string;
  workspaceRoot: string;
  id?: string;
}

export type EnqueueBotRunBusyReason =
  'active-run' | 'queued-runs' | 'rollover-in-progress';

export interface EnqueueBotRunInput {
  conversationId: string;
  clientMessageId: string;
  mode?: BotMessageMode;
  kind?: BotRunKind;
  source: BotRunSource;
  prompt: string;
  steersRunId?: string | null;
  id?: string;
}

export type EnqueueBotRunResult =
  | {
      status: 'enqueued';
      created: boolean;
      run: StoredBotRun;
    }
  | {
      status: 'busy';
      reason: EnqueueBotRunBusyReason;
    };

export type ClaimNextBotRunRefusalReason = 'stale-revision' | 'bot-disabled';
export type ClaimNextBotRunLostReason = 'active-work' | 'rollover-in-progress';

export interface ClaimNextBotRunInput {
  conversationId: string;
  expectedRevision: number;
  botRevision: number;
  botName: string;
  config: BotResolvedConfig;
  hostPid: number;
  hostStartedAt: number;
  linkId?: string;
  initialTabId?: string;
  initialLinkId?: string;
  expectedRunId?: string;
}

export type ClaimNextBotRunResult =
  | {
      status: 'claimed';
      run: StoredBotRun;
      link: StoredBotSessionLink;
    }
  | {
      status: 'empty';
    }
  | {
      status: 'lost-claim';
      reason: ClaimNextBotRunLostReason;
    }
  | {
      status: 'refused';
      reason: ClaimNextBotRunRefusalReason;
    };

export interface ClaimRolloverRunInput {
  conversationId: string;
  token: string;
  linkId: string;
  prompt: string;
  botRevision: number;
  botName: string;
  config: BotResolvedConfig;
  hostPid: number;
  hostStartedAt: number;
}

export interface SettleBotRunInput {
  runId: string;
  state: BotRunTerminalSettleState;
  error?: string | null;
  /**
   * Clears `startedAt` only when transitioning `starting -> stopped` after
   * confirmed non-delivery. Ignored for `running` rows and non-`stopped` states.
   */
  clearStartedAt?: boolean;
  /**
   * When settling a dead-owner run as `'interrupted'`, atomically releases
   * `steer_pending` on queued steering reservations targeting this run.
   */
  releasePendingSteers?: boolean;
}

export interface SettleBotRunResult {
  settled: boolean;
  run: StoredBotRun;
}

export interface ConfirmBotSteerInput {
  targetRunId: string;
  steerRunId: string;
}

export interface ConfirmBotSteerResult {
  settled: boolean;
  targetRun: StoredBotRun;
  steerRun: StoredBotRun;
}

export interface PendingSteerRunEntry {
  steerRun: StoredBotRun;
  targetRun: StoredBotRun | null;
}

export interface AddCandidateLinkInput {
  conversationId: string;
  token: string;
  tabId: string;
  predecessorLinkId: string;
  handoffSummary: string | null;
  id?: string;
}

export interface CommitRolloverResult {
  conversation: StoredBotConversation;
  activeLink: StoredBotSessionLink;
  supersededLink: StoredBotSessionLink;
}

export interface FailRolloverResult {
  conversation: StoredBotConversation;
  failedCandidate: StoredBotSessionLink | null;
  activeLink: StoredBotSessionLink | null;
}

export interface ListBotRunsInput {
  conversationId: string;
  linkId?: string;
  cursor?: string;
  limit?: number;
}

export interface ListBotRunsResult {
  runs: StoredBotRun[];
  links: StoredBotSessionLink[];
  nextCursor: string | null;
}

export interface BotRunCounts {
  total: number;
  active: number;
  rollingOver: number;
}

export interface BotRunPurgeResult {
  runsRemoved: number;
  linksRemoved: number;
  conversationsRemoved: number;
}

/**
 * Persistence port for bot conversations, linked session chains, and immutable
 * run records. Every multi-row mutation runs atomically inside one
 * `BEGIN IMMEDIATE` transaction on the shared SQLite connection.
 */
export interface BotRunRepository {
  openConversation(input: OpenBotConversationInput): BotConversationSnapshot;
  findConversation(
    botId: string,
    workspaceRoot: string,
  ): BotConversationSnapshot | null;
  enqueue(input: EnqueueBotRunInput): EnqueueBotRunResult;
  claimNext(input: ClaimNextBotRunInput): ClaimNextBotRunResult;
  claimRolloverRun(input: ClaimRolloverRunInput): StoredBotRun;
  markRunning(runId: string): StoredBotRun;
  settleRun(input: SettleBotRunInput): SettleBotRunResult;
  confirmSteer(input: ConfirmBotSteerInput): ConfirmBotSteerResult;
  releaseSteerPending(runId: string): StoredBotRun;
  listPendingSteerRuns(): PendingSteerRunEntry[];
  failQueuedRun(runId: string, errorCode: string): StoredBotRun;
  cancelQueued(conversationId: string): StoredBotRun[];
  bindSession(tabId: string, sdkSessionId: string): StoredBotSessionLink;
  beginRollover(
    conversationId: string,
    token: string,
    owner: BotRolloverOwner,
  ): StoredBotConversation;
  addCandidate(input: AddCandidateLinkInput): StoredBotSessionLink;
  commitRollover(
    conversationId: string,
    token: string,
    candidateId: string,
  ): CommitRolloverResult;
  failRollover(
    conversationId: string,
    token: string,
    reason: string,
  ): FailRolloverResult;
  listRuns(input: ListBotRunsInput): ListBotRunsResult;
  findRun(conversationId: string, runId: string): StoredBotRun | null;
  findRunByClientMessageId(
    conversationId: string,
    clientMessageId: string,
  ): StoredBotRun | null;
  findLinkBySession(idOrTabId: string): StoredBotSessionLink | null;
  activeOrLatestRun(linkId: string): StoredBotRun | null;
  listUnsettledRuns(): StoredBotRun[];
  listActiveRollovers(): StoredBotConversation[];
  countRuns(botId: string): BotRunCounts;
  purgeInTransaction(
    botId: string,
    retention?: BotRetention,
  ): BotRunPurgeResult;
}
