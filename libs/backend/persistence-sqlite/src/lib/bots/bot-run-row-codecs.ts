import { z } from 'zod';
import {
  BOT_PROMPT_MAX_LENGTH,
  BOT_RUNS_MAX_LIMIT,
  BotIdSchema,
  BotMessageFilesSchema,
  BotMessageImagesSchema,
  BotResolvedConfigSchema,
  BotRunChannelSchema,
  BotRunKindSchema,
  BotRunSourceSchema,
  BotRunStateSchema,
  BotSessionLinkStateSchema,
  RevisionSchema,
} from '@ptah-extension/shared';
import {
  BotRunRepositoryError,
  type BotRunAttachments,
  type ClaimRolloverRunInput,
  type StoredBotConversation,
  type StoredBotRun,
  type StoredBotSessionLink,
} from './bot-run-repository';

export const DEFAULT_LIST_LIMIT = 50;

export const UuidSchema = z.uuid();
export const NonBlankTextSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Must not be blank');
export const NonNegativeIntSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
export const PositiveIntSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const PromptSchema = z.string().max(BOT_PROMPT_MAX_LENGTH);
export const TerminalSettleStateSchema = z.enum([
  'completed',
  'failed',
  'stopped',
  'steered',
  'interrupted',
]);
export const CursorSchema = z.string().regex(/^[0-9]+$/);
export const ListLimitSchema = z
  .number()
  .int()
  .positive()
  .max(BOT_RUNS_MAX_LIMIT);

export const rolloverOwnerSchema = z.object({
  pid: PositiveIntSchema,
  startedAt: NonNegativeIntSchema,
});

export const liveBotClaimRowSchema = z.object({
  revision: RevisionSchema,
  enabled: z.union([z.literal(0), z.literal(1)]),
  archived_at: NonNegativeIntSchema.nullable(),
  deleted_at: NonNegativeIntSchema.nullable(),
});

export const liveBotNameRowSchema = z.object({
  name: NonBlankTextSchema.nullable(),
  deleted_at: NonNegativeIntSchema.nullable(),
});

export const nextSeqRowSchema = z.object({ next_seq: PositiveIntSchema });
export const nextOrdinalRowSchema = z.object({
  next_ordinal: PositiveIntSchema,
});
export const botRunCountRowSchema = z.object({
  total: NonNegativeIntSchema,
  active: NonNegativeIntSchema,
});
export const botRolloverCountRowSchema = z.object({
  rolling_over: NonNegativeIntSchema,
});
export const sqliteErrorDetailsSchema = z.object({
  code: z.string().optional(),
  errcode: z.number().optional(),
});

export const conversationRowSchema = z.object({
  id: UuidSchema,
  bot_id: BotIdSchema,
  workspace_root: NonBlankTextSchema,
  workspace_key: NonBlankTextSchema,
  rollover_token: NonBlankTextSchema.nullable(),
  rollover_started_at: NonNegativeIntSchema.nullable(),
  rollover_owner_pid: PositiveIntSchema.nullable(),
  rollover_owner_started_at: NonNegativeIntSchema.nullable(),
  last_rollover_failure: NonBlankTextSchema.nullable(),
  created_at: NonNegativeIntSchema,
  updated_at: NonNegativeIntSchema,
});

export const linkRowSchema = z.object({
  id: UuidSchema,
  conversation_id: UuidSchema,
  ordinal: NonNegativeIntSchema,
  tab_id: NonBlankTextSchema,
  sdk_session_id: NonBlankTextSchema.nullable(),
  state: BotSessionLinkStateSchema,
  predecessor_link_id: UuidSchema.nullable(),
  successor_id: UuidSchema.nullable(),
  handoff_summary: z.string().nullable(),
  failure: NonBlankTextSchema.nullable(),
  created_at: NonNegativeIntSchema,
  ended_at: NonNegativeIntSchema.nullable(),
});

export const runRowSchema = z.object({
  id: UuidSchema,
  conversation_id: UuidSchema,
  link_id: UuidSchema.nullable(),
  bot_id: BotIdSchema,
  bot_revision: RevisionSchema.nullable(),
  bot_name: NonBlankTextSchema,
  sequence: NonNegativeIntSchema,
  kind: BotRunKindSchema,
  trigger: z.literal('manual'),
  source: BotRunSourceSchema,
  channel: BotRunChannelSchema.nullable(),
  state: BotRunStateSchema,
  prompt: PromptSchema,
  client_message_id: NonBlankTextSchema,
  steers_run_id: UuidSchema.nullable(),
  steer_pending: z.union([z.literal(0), z.literal(1)]),
  resolved_config_json: z.string().nullable(),
  host_pid: PositiveIntSchema.nullable(),
  host_started_at: NonNegativeIntSchema.nullable(),
  error_code: NonBlankTextSchema.nullable(),
  queued_at: NonNegativeIntSchema,
  started_at: NonNegativeIntSchema.nullable(),
  ended_at: NonNegativeIntSchema.nullable(),
  sdk_session_id: NonBlankTextSchema.nullable(),
});

export const attachmentRowSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    ordinal: NonNegativeIntSchema,
    path: z.string(),
    mime: z.null(),
    bytes: z.null(),
  }),
  z.object({
    kind: z.literal('image'),
    ordinal: NonNegativeIntSchema,
    path: z.null(),
    mime: z.string(),
    bytes: z.string(),
  }),
]);

/** Validates enqueue attachments with the `bots:message` bounds; absent lists are empty. */
export function parseAttachmentsInput(
  input: Partial<BotRunAttachments> | undefined,
): BotRunAttachments {
  return {
    files: parseOrInvalid(BotMessageFilesSchema, [...(input?.files ?? [])]),
    images: parseOrInvalid(BotMessageImagesSchema, [...(input?.images ?? [])]),
  };
}

/** Decodes the `bot_run_attachments` rows of one run, ordered by kind then ordinal. */
export function decodeAttachments(rows: unknown[]): BotRunAttachments {
  const files: string[] = [];
  const images: Array<{ data: string; mediaType: string }> = [];
  for (const raw of rows) {
    const row = parseOrInvalid(attachmentRowSchema, raw);
    if (row.kind === 'file') files.push(row.path);
    else images.push({ data: row.bytes, mediaType: row.mime });
  }
  return { files, images };
}

/** Validates and normalizes {@link ClaimRolloverRunInput}, mapping failures to `'invalid'`. */
export function parseClaimRolloverRunInput(
  input: ClaimRolloverRunInput,
): ClaimRolloverRunInput {
  return {
    conversationId: parseOrInvalid(UuidSchema, input.conversationId),
    token: parseOrInvalid(NonBlankTextSchema, input.token),
    linkId: parseOrInvalid(UuidSchema, input.linkId),
    prompt: parseOrInvalid(PromptSchema, input.prompt),
    botRevision: parseOrInvalid(RevisionSchema, input.botRevision),
    botName: parseOrInvalid(NonBlankTextSchema, input.botName),
    config: parseOrInvalid(BotResolvedConfigSchema, input.config),
    hostPid: parseOrInvalid(PositiveIntSchema, input.hostPid),
    hostStartedAt: parseOrInvalid(NonNegativeIntSchema, input.hostStartedAt),
  };
}

/** Validates `input` against `schema`, mapping failures to repository `'invalid'`. */
export function parseOrInvalid<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BotRunRepositoryError('invalid', 'Bot run repository: invalid');
  }
  return result.data;
}

/** Decodes a raw `bot_conversations` row into {@link StoredBotConversation}. */
export function decodeConversation(raw: unknown): StoredBotConversation {
  const row = parseOrInvalid(conversationRowSchema, raw);
  return {
    id: row.id,
    botId: row.bot_id,
    workspaceRoot: row.workspace_root,
    rolloverToken: row.rollover_token,
    rolloverStartedAt: row.rollover_started_at,
    rolloverOwnerPid: row.rollover_owner_pid,
    rolloverOwnerStartedAt: row.rollover_owner_started_at,
    lastRolloverFailure: row.last_rollover_failure,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Decodes a raw `bot_session_links` row (with projected `successor_id`) into {@link StoredBotSessionLink}. */
export function decodeLink(raw: unknown): StoredBotSessionLink {
  const row = parseOrInvalid(linkRowSchema, raw);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    ordinal: row.ordinal,
    tabId: row.tab_id,
    sessionId: row.sdk_session_id,
    state: row.state,
    predecessorId: row.predecessor_link_id,
    successorId: row.successor_id,
    handoffSummary: row.handoff_summary,
    failure: row.failure,
    createdAt: row.created_at,
    endedAt: row.ended_at,
  };
}

/** Decodes a raw `bot_runs` row (with joined `sdk_session_id` and config JSON) into {@link StoredBotRun}. */
export function decodeRun(raw: unknown): StoredBotRun {
  const row = parseOrInvalid(runRowSchema, raw);
  let config: StoredBotRun['config'] = null;
  if (row.resolved_config_json !== null) {
    let json: unknown;
    try {
      json = JSON.parse(row.resolved_config_json);
    } catch {
      throw new BotRunRepositoryError('invalid', 'Bot run repository: invalid');
    }
    config = parseOrInvalid(BotResolvedConfigSchema, json);
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    linkId: row.link_id,
    botId: row.bot_id,
    botName: row.bot_name,
    sequence: row.sequence,
    kind: row.kind,
    trigger: row.trigger,
    source: row.source,
    channel: row.channel,
    state: row.state,
    prompt: row.prompt,
    clientMessageId: row.client_message_id,
    revision: row.bot_revision,
    config,
    steersRunId: row.steers_run_id,
    steerPending: row.steer_pending === 1,
    sessionId: row.sdk_session_id,
    hostPid: row.host_pid,
    hostStartedAt: row.host_started_at,
    error: row.error_code,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}
