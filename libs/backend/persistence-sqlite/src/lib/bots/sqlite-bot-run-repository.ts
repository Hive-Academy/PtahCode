import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  BotCallerCapSchema,
  BotIdSchema,
  BotMessageModeSchema,
  BotResolvedConfigSchema,
  BotRetentionSchema,
  BotRunChannelSchema,
  BotRunKindSchema,
  BotRunSourceSchema,
  RevisionSchema,
  type BotCallerCap,
  type BotRetention,
  type BotSessionLinkState,
} from '@ptah-extension/shared';
import {
  SqliteConnectionService,
  type SqliteDatabase,
} from '../sqlite-connection.service';
import { PERSISTENCE_TOKENS } from '../di/tokens';
import {
  BotRunRepositoryError,
  type AddCandidateLinkInput,
  type BotRunAttachments,
  type BotConversationSnapshot,
  type BotRolloverOwner,
  type BotRunCounts,
  type BotRunPurgeResult,
  type BotRunRepository,
  type BotRunRepositoryErrorCode,
  type ClaimNextBotRunInput,
  type ClaimNextBotRunResult,
  type ClaimRolloverRunInput,
  type CommitRolloverResult,
  type ConfirmBotSteerInput,
  type ConfirmBotSteerResult,
  type CountDelegationRunsInput,
  type EnqueueBotRunInput,
  type EnqueueBotRunResult,
  type FailRolloverResult,
  type ListBotRunsInput,
  type ListBotRunsResult,
  type OpenBotConversationInput,
  type OpenBotConversationWithLinkInput,
  type OpenBotDelegationConversationInput,
  type PendingSteerRunEntry,
  type RecordBotRunResultInput,
  type RecordBotRunUsageInput,
  type ReserveQueuedSteerInput,
  type ReserveQueuedSteerResult,
  type SettleBotRunInput,
  type SettleBotRunResult,
  type StoredBotConversation,
  type StoredBotRun,
  type StoredBotSessionLink,
  type WithdrawQueuedBotRunResult,
} from './bot-run-repository';
import * as codecs from './bot-run-row-codecs';
import * as sql from './bot-run-queries';
import { stricterCallerCap } from './bot-caller-cap';

const TERMINAL_STATES = new Set<string>([
  'completed',
  'failed',
  'stopped',
  'steered',
  'interrupted',
  'cancelled',
]);

function workspaceKey(workspaceRoot: string): string {
  return process.platform === 'win32'
    ? workspaceRoot.toLowerCase()
    : workspaceRoot;
}

@injectable()
export class SqliteBotRunRepository implements BotRunRepository {
  private now: () => number = Date.now;
  private newId: () => string = randomUUID;
  /** Set once a rollback itself fails, leaving the shared connection mid-transaction. */
  private unusable = false;

  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: Pick<SqliteConnectionService, 'db'>,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'debug'>,
  ) {}

  /** Configure deterministic clock and ID generator for testing. */
  configure(options: { now?: () => number; newId?: () => string }): void {
    if (options.now) this.now = options.now;
    if (options.newId) this.newId = options.newId;
  }

  private get db(): SqliteDatabase {
    if (this.unusable) {
      throw new Error(
        'Bot run repository: connection is unusable after a failed rollback.',
      );
    }
    return this.connection.db;
  }

  openConversation(input: OpenBotConversationInput): BotConversationSnapshot {
    const botId = codecs.parseOrInvalid(BotIdSchema, input.botId);
    const workspaceRoot = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      input.workspaceRoot,
    );
    const id =
      input.id === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.id);
    const key = workspaceKey(workspaceRoot);

    return this.atomic(() => {
      const existing = this.db
        .prepare(sql.SQL_DIRECT_CONVERSATION_BY_BOT_KEY)
        .get(botId, key);
      if (existing !== undefined) {
        return this.buildSnapshot(codecs.decodeConversation(existing));
      }

      const botRow = this.db.prepare(sql.SQL_BOT_DELETED_AT).get(botId) as
        { deleted_at: number | null } | undefined;
      if (!botRow || botRow.deleted_at !== null) this.fail('not-found');

      const now = this.now();
      this.db
        .prepare(sql.SQL_INSERT_CONVERSATION)
        .run(id, botId, workspaceRoot, key, now, now);
      return this.buildSnapshot(this.loadConversationById(id));
    });
  }

  openConversationWithLink(
    input: OpenBotConversationWithLinkInput,
  ): BotConversationSnapshot {
    const botId = codecs.parseOrInvalid(BotIdSchema, input.botId);
    const workspaceRoot = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      input.workspaceRoot,
    );
    const tabId = codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.tabId);
    const id =
      input.id === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.id);
    const linkId =
      input.linkId === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.linkId);
    const key = workspaceKey(workspaceRoot);

    return this.atomic(() => {
      const existing = this.db
        .prepare(sql.SQL_DIRECT_CONVERSATION_BY_BOT_KEY)
        .get(botId, key);
      const now = this.now();
      let conversation: StoredBotConversation;
      if (existing !== undefined) {
        conversation = codecs.decodeConversation(existing);
      } else {
        const botRow = this.db.prepare(sql.SQL_BOT_DELETED_AT).get(botId) as
          { deleted_at: number | null } | undefined;
        if (!botRow || botRow.deleted_at !== null) this.fail('not-found');
        this.db
          .prepare(sql.SQL_INSERT_CONVERSATION)
          .run(id, botId, workspaceRoot, key, now, now);
        conversation = this.loadConversationById(id);
      }
      if (!this.findLinkByState(conversation.id, 'active')) {
        this.db
          .prepare(sql.SQL_INSERT_ACTIVE_LINK)
          .run(
            linkId,
            conversation.id,
            this.nextOrdinal(conversation.id),
            tabId,
            now,
          );
        this.touchConversation(conversation.id, now);
        conversation = this.loadConversationById(conversation.id);
      }
      return this.buildSnapshot(conversation);
    });
  }

  openDelegationConversation(
    input: OpenBotDelegationConversationInput,
  ): BotConversationSnapshot {
    const botId = codecs.parseOrInvalid(BotIdSchema, input.botId);
    const workspaceRoot = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      input.workspaceRoot,
    );
    const spawnId = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      input.spawnId,
    );
    const tabId = codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.tabId);
    const callerCap = codecs.parseOrInvalid(
      BotCallerCapSchema,
      input.callerCap,
    );
    const id =
      input.id === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.id);
    const linkId =
      input.linkId === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.linkId);
    const key = workspaceKey(workspaceRoot);

    return this.atomic(() => {
      const existingRaw = this.db
        .prepare(sql.SQL_CONVERSATION_BY_SPAWN)
        .get(spawnId);
      if (existingRaw !== undefined) {
        const existing = codecs.decodeConversation(existingRaw);
        if (
          existing.botId !== botId ||
          workspaceKey(existing.workspaceRoot) !== key ||
          existing.callerCap?.callerSessionId !== callerCap.callerSessionId
        ) {
          this.fail('conflict');
        }
        return this.buildSnapshot(existing);
      }

      const botRow = this.db.prepare(sql.SQL_BOT_DELETED_AT).get(botId) as
        { deleted_at: number | null } | undefined;
      if (!botRow || botRow.deleted_at !== null) this.fail('not-found');

      const now = this.now();
      this.db
        .prepare(sql.SQL_INSERT_DELEGATION_CONVERSATION)
        .run(
          id,
          botId,
          workspaceRoot,
          key,
          spawnId,
          JSON.stringify(callerCap),
          now,
          now,
        );
      this.db
        .prepare(sql.SQL_INSERT_ACTIVE_LINK)
        .run(linkId, id, this.nextOrdinal(id), tabId, now);
      return this.buildSnapshot(this.loadConversationById(id));
    });
  }

  findConversationBySpawnId(spawnId: string): BotConversationSnapshot | null {
    const validSpawnId = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      spawnId,
    );
    return this.readAtomic(() => {
      const raw = this.db
        .prepare(sql.SQL_CONVERSATION_BY_SPAWN)
        .get(validSpawnId);
      return raw === undefined
        ? null
        : this.buildSnapshot(codecs.decodeConversation(raw));
    });
  }

  tightenCallerCap(
    conversationId: string,
    cap: BotCallerCap,
  ): StoredBotConversation {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, conversationId);
    const validCap = codecs.parseOrInvalid(BotCallerCapSchema, cap);

    return this.atomic(() => {
      const stored = this.loadConversationById(validId).callerCap;
      if (
        stored === null ||
        stored.callerSessionId !== validCap.callerSessionId
      ) {
        this.fail('invalid');
      }
      const updated = this.db
        .prepare(sql.SQL_SET_CALLER_CAP)
        .run(
          JSON.stringify(stricterCallerCap(stored, validCap)),
          this.now(),
          validId,
        );
      if (updated.changes !== 1) this.fail('conflict');
      return this.loadConversationById(validId);
    });
  }

  findConversationById(conversationId: string): BotConversationSnapshot | null {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, conversationId);
    return this.readAtomic(() => {
      const raw = this.db.prepare(sql.SQL_CONVERSATION_BY_ID).get(validId);
      return raw === undefined
        ? null
        : this.buildSnapshot(codecs.decodeConversation(raw));
    });
  }

  findConversation(
    botId: string,
    workspaceRoot: string,
  ): BotConversationSnapshot | null {
    const validBotId = codecs.parseOrInvalid(BotIdSchema, botId);
    const key = workspaceKey(
      codecs.parseOrInvalid(codecs.NonBlankTextSchema, workspaceRoot),
    );
    return this.readAtomic(() => {
      const raw = this.db
        .prepare(sql.SQL_DIRECT_CONVERSATION_BY_BOT_KEY)
        .get(validBotId, key);
      return raw === undefined
        ? null
        : this.buildSnapshot(codecs.decodeConversation(raw));
    });
  }

  enqueue(input: EnqueueBotRunInput): EnqueueBotRunResult {
    const conversationId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.conversationId,
    );
    const clientMessageId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.clientMessageId,
    );
    const mode =
      input.mode === undefined
        ? 'queue'
        : codecs.parseOrInvalid(BotMessageModeSchema, input.mode);
    const kind =
      input.kind === undefined
        ? 'message'
        : codecs.parseOrInvalid(BotRunKindSchema, input.kind);
    const source = codecs.parseOrInvalid(BotRunSourceSchema, input.source);
    const channel =
      input.channel === undefined || input.channel === null
        ? null
        : codecs.parseOrInvalid(BotRunChannelSchema, input.channel);
    const prompt = codecs.parseOrInvalid(codecs.PromptSchema, input.prompt);
    const attachments = codecs.parseAttachmentsInput(input.attachments);
    const steersRunId =
      input.steersRunId === undefined || input.steersRunId === null
        ? null
        : codecs.parseOrInvalid(codecs.UuidSchema, input.steersRunId);
    const id =
      input.id === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.id);

    return this.atomic(() => {
      const conversation = this.loadConversationById(conversationId);
      const existing = this.db
        .prepare(sql.SQL_RUN_BY_CLIENT_MSG)
        .get(conversationId, clientMessageId);
      if (existing !== undefined) {
        return {
          status: 'enqueued',
          created: false,
          run: codecs.decodeRun(existing),
        };
      }

      if (mode === 'if-idle') {
        if (conversation.rolloverToken !== null) {
          return { status: 'busy', reason: 'rollover-in-progress' };
        }
        if (
          this.db.prepare(sql.SQL_ACTIVE_RUN_ID).get(conversationId) !==
          undefined
        ) {
          return { status: 'busy', reason: 'active-run' };
        }
        if (
          this.db.prepare(sql.SQL_QUEUED_RUN_ID).get(conversationId) !==
          undefined
        ) {
          return { status: 'busy', reason: 'queued-runs' };
        }
      }

      const botRaw = this.db
        .prepare(sql.SQL_LIVE_BOT_NAME)
        .get(conversation.botId);
      if (botRaw === undefined) this.fail('not-found');
      const botRow = codecs.parseOrInvalid(codecs.liveBotNameRowSchema, botRaw);
      if (botRow.deleted_at !== null || botRow.name === null)
        this.fail('not-found');

      if (steersRunId !== null) {
        const steered = this.db
          .prepare(sql.SQL_RUN_CONVERSATION_ID)
          .get(steersRunId) as { conversation_id: string } | undefined;
        if (!steered) this.fail('not-found');
        if (steered.conversation_id !== conversationId) this.fail('invalid');
      }

      const { next_seq } = codecs.nextSeqRowSchema.parse(
        this.db.prepare(sql.SQL_NEXT_RUN_SEQ).get(conversationId),
      );
      const now = this.now();
      const steerPending = steersRunId !== null ? 1 : 0;
      const owner =
        conversation.kind === 'delegation' ? input.queueOwner : undefined;
      this.db
        .prepare(sql.SQL_INSERT_RUN)
        .run(
          id,
          conversationId,
          conversation.botId,
          botRow.name,
          next_seq,
          kind,
          source,
          channel,
          prompt,
          clientMessageId,
          steersRunId,
          steerPending,
          owner === undefined
            ? null
            : codecs.parseOrInvalid(codecs.PositiveIntSchema, owner.pid),
          owner === undefined
            ? null
            : codecs.parseOrInvalid(
                codecs.NonNegativeIntSchema,
                owner.startedAt,
              ),
          now,
        );
      this.insertAttachments(id, attachments);
      this.touchConversation(conversationId, now);
      return { status: 'enqueued', created: true, run: this.loadRunById(id) };
    });
  }

  claimNext(input: ClaimNextBotRunInput): ClaimNextBotRunResult {
    const conversationId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.conversationId,
    );
    const expectedRevision = codecs.parseOrInvalid(
      RevisionSchema,
      input.expectedRevision,
    );
    const botRevision = codecs.parseOrInvalid(
      RevisionSchema,
      input.botRevision,
    );
    const botName = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      input.botName,
    );
    const config = codecs.parseOrInvalid(BotResolvedConfigSchema, input.config);
    const hostPid = codecs.parseOrInvalid(
      codecs.PositiveIntSchema,
      input.hostPid,
    );
    const hostStartedAt = codecs.parseOrInvalid(
      codecs.NonNegativeIntSchema,
      input.hostStartedAt,
    );
    const linkId =
      input.linkId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.UuidSchema, input.linkId);
    const initialTabId =
      input.initialTabId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.initialTabId);
    const initialLinkId =
      input.initialLinkId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.UuidSchema, input.initialLinkId);
    const expectedRunId =
      input.expectedRunId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.UuidSchema, input.expectedRunId);
    const promotedRunId =
      input.promotedRunId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.UuidSchema, input.promotedRunId);
    if (expectedRunId !== undefined && promotedRunId !== undefined) {
      this.fail('invalid');
    }

    return this.atomic(() => {
      const conversation = this.loadConversationById(conversationId);
      if (conversation.rolloverToken !== null) {
        return { status: 'lost-claim', reason: 'rollover-in-progress' };
      }
      if (
        this.db.prepare(sql.SQL_ACTIVE_RUN_ID).get(conversationId) !== undefined
      ) {
        return { status: 'lost-claim', reason: 'active-work' };
      }
      const targetRaw =
        promotedRunId === undefined
          ? this.findClaimCandidate(conversationId, expectedRunId)
          : this.findPromotedClaimCandidate(conversationId, promotedRunId);
      if (targetRaw === undefined) return { status: 'empty' };
      const target = codecs.decodeRun(targetRaw);

      const botRaw = this.db
        .prepare(sql.SQL_LIVE_BOT_CLAIM_STATE)
        .get(conversation.botId);
      if (botRaw === undefined)
        return { status: 'refused', reason: 'bot-disabled' };
      const liveBot = codecs.parseOrInvalid(
        codecs.liveBotClaimRowSchema,
        botRaw,
      );
      if (
        liveBot.deleted_at !== null ||
        liveBot.archived_at !== null ||
        liveBot.enabled !== 1
      ) {
        return { status: 'refused', reason: 'bot-disabled' };
      }
      if (liveBot.revision !== expectedRevision) {
        return { status: 'refused', reason: 'stale-revision' };
      }
      if (conversation.kind === 'delegation') {
        this.requireDelegationCaller(conversation, config);
        // A follow-up can tighten the cap after the pump resolved the policy.
        if (
          JSON.stringify(config.policy.callerCap) !==
          JSON.stringify(conversation.callerCap)
        ) {
          return { status: 'refused', reason: 'stale-revision' };
        }
      }

      const now = this.now();
      const link = this.resolveOrCreateActiveLink(
        conversationId,
        linkId,
        initialTabId,
        initialLinkId,
        now,
      );
      const updated = this.db
        .prepare(sql.SQL_CLAIM_RUN)
        .run(
          link.id,
          botRevision,
          botName,
          JSON.stringify(config),
          hostPid,
          hostStartedAt,
          now,
          target.id,
        );
      if (updated.changes !== 1) this.fail('conflict');
      this.touchConversation(conversationId, now);
      return {
        status: 'claimed',
        run: this.loadRunById(target.id),
        link,
        attachments: codecs.decodeAttachments(
          this.db.prepare(sql.SQL_RUN_ATTACHMENTS).all(target.id),
        ),
      };
    });
  }

  claimRolloverRun(input: ClaimRolloverRunInput): StoredBotRun {
    const parsed = codecs.parseClaimRolloverRunInput(input);
    return this.atomic(() => {
      const conversation = this.assertRolloverToken(
        parsed.conversationId,
        parsed.token,
      );
      const link = this.loadLinkById(parsed.linkId);
      if (
        link.conversationId !== parsed.conversationId ||
        (link.state !== 'active' && link.state !== 'candidate')
      ) {
        this.fail('conflict');
      }
      if (
        this.db.prepare(sql.SQL_ACTIVE_RUN_ID).get(parsed.conversationId) !==
        undefined
      ) {
        this.fail('active-work');
      }
      const botRaw = this.db
        .prepare(sql.SQL_LIVE_BOT_CLAIM_STATE)
        .get(conversation.botId);
      if (botRaw === undefined) this.fail('not-found');
      const liveBot = codecs.parseOrInvalid(
        codecs.liveBotClaimRowSchema,
        botRaw,
      );
      if (liveBot.deleted_at !== null) this.fail('not-found');
      if (
        liveBot.archived_at !== null ||
        liveBot.enabled !== 1 ||
        liveBot.revision !== parsed.botRevision
      ) {
        this.fail('conflict');
      }

      const { next_seq } = codecs.nextSeqRowSchema.parse(
        this.db.prepare(sql.SQL_NEXT_RUN_SEQ).get(parsed.conversationId),
      );
      const id = this.newId();
      const clientMessageId = this.newId();
      const now = this.now();
      this.db
        .prepare(sql.SQL_INSERT_ROLLOVER_RUN)
        .run(
          id,
          parsed.conversationId,
          link.id,
          conversation.botId,
          parsed.botRevision,
          parsed.botName,
          next_seq,
          parsed.prompt,
          clientMessageId,
          JSON.stringify(parsed.config),
          parsed.hostPid,
          parsed.hostStartedAt,
          now,
          now,
        );
      this.touchConversation(parsed.conversationId, now);
      return this.loadRunById(id);
    });
  }

  markRunning(runId: string): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    return this.atomic(() => {
      const existing = this.loadRunById(validId);
      if (existing.state !== 'starting') this.fail('conflict');
      if (this.db.prepare(sql.SQL_MARK_RUNNING).run(validId).changes !== 1)
        this.fail('conflict');
      return this.loadRunById(validId);
    });
  }

  settleRun(input: SettleBotRunInput): SettleBotRunResult {
    const runId = codecs.parseOrInvalid(codecs.UuidSchema, input.runId);
    const state = codecs.parseOrInvalid(
      codecs.TerminalSettleStateSchema,
      input.state,
    );
    const error =
      input.error === undefined || input.error === null
        ? null
        : codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.error);

    return this.atomic(() => {
      const existing = this.loadRunById(runId);
      if (existing.state === 'queued') this.fail('conflict');
      if (TERMINAL_STATES.has(existing.state))
        return { settled: false, run: existing };

      const now = this.now();
      const shouldClearStartedAt =
        input.clearStartedAt === true &&
        state === 'stopped' &&
        existing.state === 'starting';
      const changed = shouldClearStartedAt
        ? this.db
            .prepare(sql.SQL_SETTLE_RUN_CLEAR_STARTED)
            .run(error, now, runId)
        : this.db.prepare(sql.SQL_SETTLE_RUN).run(state, error, now, runId);
      if (changed.changes !== 1)
        return { settled: false, run: this.loadRunById(runId) };

      if (state === 'interrupted' && input.releasePendingSteers === true) {
        this.db.prepare(sql.SQL_RELEASE_STEERS_FOR_TARGET).run(runId);
      }

      this.touchConversation(existing.conversationId, now);
      return { settled: true, run: this.loadRunById(runId) };
    });
  }

  confirmSteer(input: ConfirmBotSteerInput): ConfirmBotSteerResult {
    const targetRunId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.targetRunId,
    );
    const steerRunId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.steerRunId,
    );
    if (targetRunId === steerRunId) this.fail('invalid');

    return this.atomic(() => {
      const target = this.loadRunById(targetRunId);
      const steer = this.loadRunById(steerRunId);
      if (target.conversationId !== steer.conversationId) this.fail('invalid');
      if (steer.steersRunId !== null && steer.steersRunId !== target.id) {
        this.fail('invalid');
      }
      if (target.state === 'queued') this.fail('conflict');

      const now = this.now();
      let settled = false;
      if (!TERMINAL_STATES.has(target.state)) {
        const changed = this.db
          .prepare(sql.SQL_SETTLE_RUN)
          .run('steered', null, now, targetRunId);
        settled = changed.changes === 1;
      }

      const cleared = this.db
        .prepare(sql.SQL_RELEASE_STEER_PENDING)
        .run(steerRunId).changes;

      if (settled || cleared > 0) {
        this.touchConversation(target.conversationId, now);
      }
      return {
        settled,
        targetRun: this.loadRunById(targetRunId),
        steerRun: this.loadRunById(steerRunId),
      };
    });
  }

  recordRunUsage(runId: string, usage: RecordBotRunUsageInput): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    const input = codecs.parseOrInvalid(codecs.runUsageInputSchema, usage);
    return this.atomic(() => {
      const run = this.loadRunById(validId);
      this.db
        .prepare(sql.SQL_RECORD_RUN_USAGE)
        .run(
          input.inputTokens === undefined ? run.inputTokens : input.inputTokens,
          input.outputTokens === undefined
            ? run.outputTokens
            : input.outputTokens,
          input.costUsd === undefined ? run.costUsd : input.costUsd,
          input.costSource === undefined ? run.costSource : input.costSource,
          validId,
        );
      return this.loadRunById(validId);
    });
  }

  recordRunResult(
    runId: string,
    result: RecordBotRunResultInput,
  ): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    const input = codecs.parseOrInvalid(codecs.runResultInputSchema, result);
    return this.atomic(() => {
      const run = this.loadRunById(validId);
      this.db
        .prepare(sql.SQL_RECORD_RUN_RESULT)
        .run(
          input.resultText === undefined ? run.resultText : input.resultText,
          input.transcriptRef === undefined
            ? run.transcriptRef
            : input.transcriptRef,
          validId,
        );
      return this.loadRunById(validId);
    });
  }

  releaseSteerPending(runId: string): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    return this.atomic(() => {
      const existing = this.loadRunById(validId);
      const cleared = this.db
        .prepare(sql.SQL_RELEASE_STEER_PENDING)
        .run(validId).changes;
      if (cleared > 0) {
        this.touchConversation(existing.conversationId, this.now());
      }
      return this.loadRunById(validId);
    });
  }

  listPendingSteerRuns(): PendingSteerRunEntry[] {
    return this.readAtomic(() => {
      const rows = this.db.prepare(sql.SQL_PENDING_STEER_RUNS).all();
      return rows.map((raw) => {
        const steerRun = codecs.decodeRun(raw);
        let targetRun: StoredBotRun | null = null;
        if (steerRun.steersRunId !== null) {
          const targetRaw = this.db
            .prepare(sql.SQL_RUN_BY_ID)
            .get(steerRun.steersRunId);
          targetRun =
            targetRaw === undefined ? null : codecs.decodeRun(targetRaw);
        }
        return { steerRun, targetRun };
      });
    });
  }

  failQueuedRun(runId: string, errorCode: string): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    const validErrorCode = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      errorCode,
    );

    return this.atomic(() => {
      const existing = this.loadRunById(validId);
      if (existing.state !== 'queued') this.fail('conflict');
      const now = this.now();
      if (
        this.db
          .prepare(sql.SQL_FAIL_QUEUED_RUN)
          .run(validErrorCode, now, validId).changes !== 1
      ) {
        this.fail('conflict');
      }
      this.touchConversation(existing.conversationId, now);
      return this.loadRunById(validId);
    });
  }

  cancelQueued(conversationId: string): StoredBotRun[] {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, conversationId);
    return this.atomic(() => {
      this.loadConversationById(validId);
      const queuedRows = this.db.prepare(sql.SQL_QUEUED_RUNS_FIFO).all(validId);
      if (queuedRows.length === 0) return [];

      const now = this.now();
      this.db.prepare(sql.SQL_CANCEL_QUEUED).run(now, validId);
      this.touchConversation(validId, now);
      return queuedRows.map((raw) => ({
        ...codecs.decodeRun(raw),
        state: 'cancelled' as const,
        steerPending: false,
        endedAt: now,
      }));
    });
  }

  withdrawQueuedRun(
    conversationId: string,
    runId: string,
  ): WithdrawQueuedBotRunResult {
    const validConvId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      conversationId,
    );
    const validRunId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    return this.atomic(() => {
      this.loadConversationById(validConvId);
      const now = this.now();
      const changed = this.db
        .prepare(sql.SQL_WITHDRAW_QUEUED_RUN)
        .run(now, validRunId, validConvId).changes;
      if (changed === 1) this.touchConversation(validConvId, now);
      const raw = this.db
        .prepare(sql.SQL_RUN_BY_ID_AND_CONV)
        .get(validRunId, validConvId);
      return {
        withdrawn: changed === 1,
        run: raw === undefined ? null : codecs.decodeRun(raw),
      };
    });
  }

  reserveQueuedSteer(input: ReserveQueuedSteerInput): ReserveQueuedSteerResult {
    const conversationId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.conversationId,
    );
    const runId = codecs.parseOrInvalid(codecs.UuidSchema, input.runId);
    const targetRunId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.targetRunId,
    );
    if (runId === targetRunId) this.fail('invalid');
    return this.atomic(() => {
      const conversation = this.loadConversationById(conversationId);
      if (conversation.rolloverToken !== null)
        this.fail('rollover-in-progress');
      const active = this.db
        .prepare(sql.SQL_ACTIVE_RUN_ID)
        .get(conversationId) as { id: string } | undefined;
      if (active?.id !== targetRunId) this.fail('conflict');
      const changed = this.db
        .prepare(sql.SQL_RESERVE_QUEUED_STEER)
        .run(targetRunId, runId, conversationId).changes;
      const now = this.now();
      if (changed === 1) this.touchConversation(conversationId, now);
      const raw = this.db
        .prepare(sql.SQL_RUN_BY_ID_AND_CONV)
        .get(runId, conversationId);
      return {
        reserved: changed === 1,
        run: raw === undefined ? null : codecs.decodeRun(raw),
      };
    });
  }

  revertSteerReservation(runId: string): StoredBotRun {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    return this.atomic(() => {
      const existing = this.loadRunById(validId);
      const changed = this.db
        .prepare(sql.SQL_REVERT_STEER_RESERVATION)
        .run(validId).changes;
      if (changed === 1) {
        this.touchConversation(existing.conversationId, this.now());
      }
      return this.loadRunById(validId);
    });
  }

  bindSession(tabId: string, sdkSessionId: string): StoredBotSessionLink {
    const validTabId = codecs.parseOrInvalid(codecs.NonBlankTextSchema, tabId);
    const validSessionId = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      sdkSessionId,
    );

    return this.atomic(() => {
      const raw = this.db.prepare(sql.SQL_LINK_BY_TAB).get(validTabId);
      if (raw === undefined) this.fail('not-found');
      const link = codecs.decodeLink(raw);

      if (link.state === 'superseded' || link.state === 'failed')
        this.fail('conflict');
      if (link.sessionId === validSessionId) return link;
      if (link.sessionId !== null) this.fail('conflict');
      if (
        this.db
          .prepare(sql.SQL_DUPLICATE_SDK_SESSION)
          .get(validSessionId, link.id) !== undefined
      ) {
        this.fail('conflict');
      }

      const updated = this.db
        .prepare(sql.SQL_BIND_LINK_SESSION)
        .run(validSessionId, link.id);
      if (updated.changes !== 1) this.fail('conflict');
      return this.loadLinkById(link.id);
    });
  }

  beginRollover(
    conversationId: string,
    token: string,
    owner: BotRolloverOwner,
  ): StoredBotConversation {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, conversationId);
    const validToken = codecs.parseOrInvalid(codecs.NonBlankTextSchema, token);
    const validOwner = codecs.parseOrInvalid(codecs.rolloverOwnerSchema, owner);

    return this.atomic(() => {
      if (this.loadConversationById(validId).kind !== 'direct') {
        this.fail('invalid');
      }
      this.assertIdleAndNoRollover(validId);
      if (!this.findLinkByState(validId, 'active')) this.fail('conflict');

      const now = this.now();
      const updated = this.db
        .prepare(sql.SQL_BEGIN_ROLLOVER)
        .run(
          validToken,
          now,
          validOwner.pid,
          validOwner.startedAt,
          now,
          validId,
        );
      if (updated.changes !== 1) this.fail('rollover-in-progress');
      return this.loadConversationById(validId);
    });
  }

  addCandidate(input: AddCandidateLinkInput): StoredBotSessionLink {
    const conversationId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.conversationId,
    );
    const token = codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.token);
    const tabId = codecs.parseOrInvalid(codecs.NonBlankTextSchema, input.tabId);
    const predecessorLinkId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.predecessorLinkId,
    );
    const handoffSummary =
      input.handoffSummary === null
        ? null
        : z.string().parse(input.handoffSummary);
    const id =
      input.id === undefined
        ? this.newId()
        : codecs.parseOrInvalid(codecs.UuidSchema, input.id);

    return this.atomic(() => {
      this.assertRolloverToken(conversationId, token);
      const predecessor = this.loadLinkById(predecessorLinkId);
      if (
        predecessor.conversationId !== conversationId ||
        predecessor.state !== 'active'
      ) {
        this.fail('conflict');
      }
      if (this.findLinkByState(conversationId, 'candidate'))
        this.fail('conflict');

      const now = this.now();
      this.db
        .prepare(sql.SQL_INSERT_CANDIDATE_LINK)
        .run(
          id,
          conversationId,
          this.nextOrdinal(conversationId),
          tabId,
          predecessorLinkId,
          handoffSummary,
          now,
        );
      this.touchConversation(conversationId, now);
      return this.loadLinkById(id);
    });
  }

  commitRollover(
    conversationId: string,
    token: string,
    candidateId: string,
  ): CommitRolloverResult {
    const validConvId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      conversationId,
    );
    const validToken = codecs.parseOrInvalid(codecs.NonBlankTextSchema, token);
    const validCandidateId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      candidateId,
    );

    return this.atomic(() => {
      this.assertRolloverToken(validConvId, validToken);
      const candidate = this.loadLinkById(validCandidateId);
      if (
        candidate.conversationId !== validConvId ||
        candidate.state !== 'candidate'
      ) {
        this.fail('conflict');
      }
      const oldActive = this.findLinkByState(validConvId, 'active');
      if (!oldActive) this.fail('conflict');

      const now = this.now();
      // Retire old active link before promoting candidate so the partial unique
      // index on state = 'active' stays satisfied throughout the transaction.
      if (
        this.db.prepare(sql.SQL_RETIRE_ACTIVE_LINK).run(now, oldActive.id)
          .changes !== 1
      )
        this.fail('conflict');
      if (
        this.db.prepare(sql.SQL_PROMOTE_CANDIDATE_LINK).run(validCandidateId)
          .changes !== 1
      )
        this.fail('conflict');
      if (
        this.db
          .prepare(sql.SQL_COMMIT_ROLLOVER_CONV)
          .run(now, validConvId, validToken).changes !== 1
      ) {
        this.fail('conflict');
      }

      return {
        conversation: this.loadConversationById(validConvId),
        activeLink: this.loadLinkById(validCandidateId),
        supersededLink: this.loadLinkById(oldActive.id),
      };
    });
  }

  failRollover(
    conversationId: string,
    token: string,
    reason: string,
  ): FailRolloverResult {
    const validConvId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      conversationId,
    );
    const validToken = codecs.parseOrInvalid(codecs.NonBlankTextSchema, token);
    const validReason = codecs.parseOrInvalid(
      codecs.NonBlankTextSchema,
      reason,
    );

    return this.atomic(() => {
      this.assertRolloverToken(validConvId, validToken);
      const now = this.now();
      const candidate = this.findLinkByState(validConvId, 'candidate');
      let failedCandidateId: string | null = null;
      if (candidate) {
        if (
          this.db
            .prepare(sql.SQL_FAIL_CANDIDATE_LINK)
            .run(validReason, now, candidate.id).changes !== 1
        ) {
          this.fail('conflict');
        }
        failedCandidateId = candidate.id;
      }

      if (
        this.db
          .prepare(sql.SQL_FAIL_ROLLOVER_CONV)
          .run(validReason, now, validConvId, validToken).changes !== 1
      ) {
        this.fail('conflict');
      }

      return {
        conversation: this.loadConversationById(validConvId),
        failedCandidate:
          failedCandidateId === null
            ? null
            : this.loadLinkById(failedCandidateId),
        activeLink: this.findLinkByState(validConvId, 'active'),
      };
    });
  }

  listRuns(input: ListBotRunsInput): ListBotRunsResult {
    const conversationId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      input.conversationId,
    );
    const linkId =
      input.linkId === undefined
        ? undefined
        : codecs.parseOrInvalid(codecs.UuidSchema, input.linkId);
    const limit =
      input.limit === undefined
        ? codecs.DEFAULT_LIST_LIMIT
        : codecs.parseOrInvalid(codecs.ListLimitSchema, input.limit);
    const cursor =
      input.cursor === undefined
        ? undefined
        : Number(codecs.parseOrInvalid(codecs.CursorSchema, input.cursor));

    return this.readAtomic(() => {
      this.loadConversationById(conversationId);
      const rawRows =
        linkId !== undefined
          ? cursor === undefined
            ? this.db
                .prepare(sql.SQL_LIST_RUNS_BY_LINK)
                .all(conversationId, linkId, limit + 1)
            : this.db
                .prepare(sql.SQL_LIST_RUNS_BY_LINK_CURSOR)
                .all(conversationId, linkId, cursor, limit + 1)
          : cursor === undefined
            ? this.db.prepare(sql.SQL_LIST_RUNS).all(conversationId, limit + 1)
            : this.db
                .prepare(sql.SQL_LIST_RUNS_CURSOR)
                .all(conversationId, cursor, limit + 1);

      const hasMore = rawRows.length > limit;
      const runs = (hasMore ? rawRows.slice(0, limit) : rawRows).map((raw) =>
        codecs.decodeRun(raw),
      );
      const nextCursor =
        hasMore && runs.length > 0
          ? String(runs[runs.length - 1].sequence)
          : null;
      const links = this.db
        .prepare(sql.SQL_LINKS_BY_CONVERSATION)
        .all(conversationId)
        .map((raw) => codecs.decodeLink(raw));
      return { runs, links, nextCursor };
    });
  }

  findRun(conversationId: string, runId: string): StoredBotRun | null {
    const validConvId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      conversationId,
    );
    const validRunId = codecs.parseOrInvalid(codecs.UuidSchema, runId);
    const raw = this.db
      .prepare(sql.SQL_RUN_BY_ID_AND_CONV)
      .get(validRunId, validConvId);
    return raw === undefined ? null : codecs.decodeRun(raw);
  }

  findRunByClientMessageId(
    conversationId: string,
    clientMessageId: string,
  ): StoredBotRun | null {
    const validConvId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      conversationId,
    );
    const validClientMsgId = codecs.parseOrInvalid(
      codecs.UuidSchema,
      clientMessageId,
    );
    const raw = this.db
      .prepare(sql.SQL_RUN_BY_CLIENT_MSG)
      .get(validConvId, validClientMsgId);
    return raw === undefined ? null : codecs.decodeRun(raw);
  }

  findLinkBySession(idOrTabId: string): StoredBotSessionLink | null {
    const key = codecs.parseOrInvalid(codecs.NonBlankTextSchema, idOrTabId);
    const raw = this.db
      .prepare(sql.SQL_LINK_BY_SESSION_OR_TAB)
      .get(key, key, key);
    return raw === undefined ? null : codecs.decodeLink(raw);
  }

  activeOrLatestRun(linkId: string): StoredBotRun | null {
    const validId = codecs.parseOrInvalid(codecs.UuidSchema, linkId);
    const raw = this.db.prepare(sql.SQL_ACTIVE_OR_LATEST_BY_LINK).get(validId);
    if (raw === undefined) return null;
    const run = codecs.decodeRun(raw);
    if (run.state === 'starting' || run.state === 'running') {
      const conversation = this.loadConversationById(run.conversationId);
      if (conversation.kind === 'delegation') {
        this.requireDelegationCaller(conversation, run.config);
      }
    }
    return run;
  }

  // A later follow-up can tighten the cap, but the caller cannot change.
  private requireDelegationCaller(
    conversation: StoredBotConversation,
    config: StoredBotRun['config'],
  ): void {
    if (
      config?.policy.delegated !== true ||
      !config.policy.callerCap ||
      config.policy.callerCap.callerSessionId !==
        conversation.callerCap?.callerSessionId
    ) {
      this.fail('invalid');
    }
  }

  listUnsettledRuns(): StoredBotRun[] {
    return this.db
      .prepare(sql.SQL_UNSETTLED_RUNS)
      .all()
      .map((raw) => codecs.decodeRun(raw));
  }

  listOrphanedDelegationQueues(): string[] {
    return this.db
      .prepare(sql.SQL_ORPHANED_DELEGATION_QUEUES)
      .all()
      .map((raw) => codecs.parseOrInvalid(codecs.conversationIdRowSchema, raw))
      .map(({ id }) => id);
  }

  listActiveRollovers(): StoredBotConversation[] {
    return this.db
      .prepare(sql.SQL_ACTIVE_ROLLOVERS)
      .all()
      .map((raw) => codecs.decodeConversation(raw));
  }

  countRuns(botId: string): BotRunCounts {
    const validId = codecs.parseOrInvalid(BotIdSchema, botId);
    return this.readAtomic(() => {
      const counts = codecs.botRunCountRowSchema.parse(
        this.db.prepare(sql.SQL_COUNT_RUNS_FOR_BOT).get(validId),
      );
      const rollovers = codecs.botRolloverCountRowSchema.parse(
        this.db.prepare(sql.SQL_COUNT_ROLLOVERS_FOR_BOT).get(validId),
      );
      return {
        total: counts.total,
        active: counts.active,
        rollingOver: rollovers.rolling_over,
      };
    });
  }

  countDelegationRuns(filter: CountDelegationRunsInput): number {
    const botId =
      filter.botId === undefined
        ? null
        : codecs.parseOrInvalid(BotIdSchema, filter.botId);
    const callerSessionId =
      filter.callerSessionId === undefined
        ? null
        : codecs.parseOrInvalid(
            codecs.NonBlankTextSchema,
            filter.callerSessionId,
          );
    return codecs.parseOrInvalid(
      codecs.delegationRunCountRowSchema,
      this.db
        .prepare(sql.SQL_COUNT_DELEGATION_RUNS)
        .get(botId, botId, callerSessionId, callerSessionId),
    ).delegation_runs;
  }

  purgeInTransaction(
    botId: string,
    retention?: BotRetention,
  ): BotRunPurgeResult {
    const validId = codecs.parseOrInvalid(BotIdSchema, botId);
    const parsedRetention =
      retention === undefined
        ? { memory: 'keep' as const, history: 'purge' as const }
        : codecs.parseOrInvalid(BotRetentionSchema, retention);

    const runBody = (): BotRunPurgeResult => {
      if (
        this.db.prepare(sql.SQL_ACTIVE_RUN_FOR_BOT).get(validId) !== undefined
      )
        this.fail('active-work');
      if (
        this.db.prepare(sql.SQL_ACTIVE_ROLLOVER_FOR_BOT).get(validId) !==
        undefined
      )
        this.fail('active-work');

      // Attachments are not history: they go with the bot in both modes, and
      // before the runs (RESTRICT foreign key).
      this.db.prepare(sql.SQL_DELETE_ATTACHMENTS_FOR_BOT).run(validId);
      if (parsedRetention.history === 'keep') {
        return { runsRemoved: 0, linksRemoved: 0, conversationsRemoved: 0 };
      }

      // Break self-referential RESTRICT FKs before bulk-deleting runs and links.
      this.db.prepare(sql.SQL_CLEAR_STEERS_FOR_BOT).run(validId);
      const runsRemoved = this.db
        .prepare(sql.SQL_DELETE_RUNS_FOR_BOT)
        .run(validId).changes;
      this.db.prepare(sql.SQL_CLEAR_LINK_PREDECESSORS_FOR_BOT).run(validId);
      const linksRemoved = this.db
        .prepare(sql.SQL_DELETE_LINKS_FOR_BOT)
        .run(validId).changes;
      const conversationsRemoved = this.db
        .prepare(sql.SQL_DELETE_CONVERSATIONS_FOR_BOT)
        .run(validId).changes;
      return { runsRemoved, linksRemoved, conversationsRemoved };
    };

    if (this.db.inTransaction) {
      try {
        return runBody();
      } catch (error: unknown) {
        throw this.normalize(error);
      }
    }
    return this.atomic(runBody);
  }

  private assertIdleAndNoRollover(
    conversationId: string,
  ): StoredBotConversation {
    const conversation = this.loadConversationById(conversationId);
    if (conversation.rolloverToken !== null) this.fail('rollover-in-progress');
    if (
      this.db.prepare(sql.SQL_ACTIVE_RUN_ID).get(conversationId) !== undefined
    )
      this.fail('active-work');
    return conversation;
  }

  private assertRolloverToken(
    conversationId: string,
    token: string,
  ): StoredBotConversation {
    const conversation = this.loadConversationById(conversationId);
    if (
      conversation.rolloverToken === null ||
      conversation.rolloverToken !== token
    )
      this.fail('conflict');
    return conversation;
  }

  /** Writes the attachment rows of a run inserted in the same transaction. */
  private insertAttachments(
    runId: string,
    attachments: BotRunAttachments,
  ): void {
    const insert = this.db.prepare(sql.SQL_INSERT_RUN_ATTACHMENT);
    attachments.files.forEach((path, ordinal) => {
      insert.run(runId, 'file', ordinal, path, null, null);
    });
    attachments.images.forEach((image, ordinal) => {
      insert.run(runId, 'image', ordinal, null, image.mediaType, image.data);
    });
  }

  private touchConversation(conversationId: string, now: number): void {
    this.db.prepare(sql.SQL_TOUCH_CONVERSATION).run(now, conversationId);
  }

  private nextOrdinal(conversationId: string): number {
    return codecs.nextOrdinalRowSchema.parse(
      this.db.prepare(sql.SQL_NEXT_LINK_ORDINAL).get(conversationId),
    ).next_ordinal;
  }

  private findLinkByState(
    conversationId: string,
    state: BotSessionLinkState,
  ): StoredBotSessionLink | null {
    const raw = this.db
      .prepare(sql.SQL_LINK_BY_STATE)
      .get(conversationId, state);
    return raw === undefined ? null : codecs.decodeLink(raw);
  }

  /** The promoted run when it is still a plain queued run, else undefined. */
  private findPromotedClaimCandidate(
    conversationId: string,
    promotedRunId: string,
  ): unknown {
    const raw = this.db
      .prepare(sql.SQL_RUN_BY_ID_AND_CONV)
      .get(promotedRunId, conversationId);
    if (raw === undefined) return undefined;
    const run = codecs.decodeRun(raw);
    return run.state === 'queued' && !run.steerPending ? raw : undefined;
  }

  private findClaimCandidate(
    conversationId: string,
    expectedRunId: string | undefined,
  ): unknown {
    if (expectedRunId !== undefined) {
      const raw = this.db
        .prepare(sql.SQL_RUN_BY_ID_AND_CONV)
        .get(expectedRunId, conversationId);
      if (raw === undefined) this.fail('not-found');
      const run = codecs.decodeRun(raw);
      if (run.state !== 'queued' || run.steerPending) this.fail('conflict');
      const topRaw = this.db
        .prepare(sql.SQL_NEXT_QUEUED_RUN)
        .get(conversationId);
      if (topRaw !== undefined && codecs.decodeRun(topRaw).id !== run.id) {
        this.fail('conflict');
      }
      return raw;
    }
    return this.db.prepare(sql.SQL_NEXT_QUEUED_RUN).get(conversationId);
  }

  private resolveOrCreateActiveLink(
    conversationId: string,
    linkId: string | undefined,
    initialTabId: string | undefined,
    initialLinkId: string | undefined,
    now: number,
  ): StoredBotSessionLink {
    const active = this.findLinkByState(conversationId, 'active');
    if (active) {
      if (linkId !== undefined && linkId !== active.id) this.fail('conflict');
      return active;
    }
    if (linkId !== undefined) {
      const specified = this.loadLinkById(linkId);
      if (
        specified.conversationId !== conversationId ||
        specified.state !== 'active'
      )
        this.fail('conflict');
      return specified;
    }
    if (initialTabId === undefined) this.fail('invalid');

    const newLinkId = initialLinkId ?? this.newId();
    this.db
      .prepare(sql.SQL_INSERT_ACTIVE_LINK)
      .run(
        newLinkId,
        conversationId,
        this.nextOrdinal(conversationId),
        initialTabId,
        now,
      );
    return this.loadLinkById(newLinkId);
  }

  private buildSnapshot(
    conversation: StoredBotConversation,
  ): BotConversationSnapshot {
    const activeRunRaw = this.db
      .prepare(sql.SQL_ACTIVE_RUN_FOR_CONV)
      .get(conversation.id);
    const queuedRaw = this.db.prepare(sql.SQL_QUEUED_RUNS).all(conversation.id);
    return {
      conversation,
      activeLink: this.findLinkByState(conversation.id, 'active'),
      candidateLink: this.findLinkByState(conversation.id, 'candidate'),
      activeRun:
        activeRunRaw === undefined ? null : codecs.decodeRun(activeRunRaw),
      queued: queuedRaw.map((raw) => codecs.decodeRun(raw)),
    };
  }

  private loadConversationById(id: string): StoredBotConversation {
    const raw = this.db.prepare(sql.SQL_CONVERSATION_BY_ID).get(id);
    if (raw === undefined) this.fail('not-found');
    return codecs.decodeConversation(raw);
  }

  private loadLinkById(id: string): StoredBotSessionLink {
    const raw = this.db.prepare(sql.SQL_LINK_BY_ID).get(id);
    if (raw === undefined) this.fail('not-found');
    return codecs.decodeLink(raw);
  }

  private loadRunById(id: string): StoredBotRun {
    const raw = this.db.prepare(sql.SQL_RUN_BY_ID).get(id);
    if (raw === undefined) this.fail('not-found');
    return codecs.decodeRun(raw);
  }

  private atomic<T>(work: () => T): T {
    const db = this.db;
    if (db.inTransaction) {
      throw new BotRunRepositoryError('invalid', 'Nested bot run transaction');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error: unknown) {
      if (db.inTransaction) {
        try {
          db.exec('ROLLBACK');
        } catch (rollbackError: unknown) {
          // degradation-audit: reported - retain the original operation error.
          this.logger.debug(
            '[bots] run repository rollback failed; preserving original error',
            {
              errorType:
                rollbackError instanceof Error ? rollbackError.name : 'unknown',
            },
          );
          if (db.inTransaction) this.unusable = true;
        }
      }
      throw this.normalize(error);
    }
  }

  private readAtomic<T>(work: () => T): T {
    const db = this.db;
    if (db.inTransaction) return work();
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error: unknown) {
      if (db.inTransaction) {
        try {
          db.exec('ROLLBACK');
        } catch {
          if (db.inTransaction) this.unusable = true;
        }
      }
      throw this.normalize(error);
    }
  }

  private normalize(error: unknown): unknown {
    if (error instanceof BotRunRepositoryError) return error;
    const details = codecs.sqliteErrorDetailsSchema.safeParse(error);
    if (
      error instanceof z.ZodError ||
      (details.success &&
        (details.data.code?.startsWith('SQLITE_CONSTRAINT') ||
          (details.data.errcode !== undefined &&
            (details.data.errcode & 255) === 19)))
    ) {
      return new BotRunRepositoryError(
        'invalid',
        'Bot run repository: invalid',
      );
    }
    return error;
  }

  private fail(code: BotRunRepositoryErrorCode): never {
    throw new BotRunRepositoryError(code, `Bot run repository: ${code}`);
  }
}
