import { z } from 'zod';
import {
  BotIdSchema,
  BotMemoryScopeSchema,
  BotSkillRefSchema,
  RevisionSchema,
} from './rpc-bots.schemas';
import { CHAT_TURN_ATTACHMENT_LIMITS } from './rpc/rpc-chat.types';
import { toAllowedMediaType } from '../utils/image-media-type';

export const BOT_PROMPT_MAX_LENGTH = 100_000;
export const BOT_RUNS_MAX_LIMIT = 100;
export const BOT_TRANSCRIPT_MAX_LIMIT = 100;
export const BOT_TRANSCRIPT_TEXT_MAX_LENGTH = 50_000;

const UuidSchema = z.uuid();
const TimestampSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const NonNegativeIntSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const TextSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Must not be blank');
const PromptSchema = TextSchema.max(BOT_PROMPT_MAX_LENGTH);
const IdentitySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const ModelSchema = z.string().trim().min(1).max(200);
const EffortSchema = z.string().trim().min(1).max(64);

export const BotRunStateSchema = z.enum([
  'queued',
  'starting',
  'running',
  'completed',
  'failed',
  'stopped',
  'steered',
  'interrupted',
  'cancelled',
]);
export const BotRunKindSchema = z.enum(['message', 'rollover']);
export const BotRunSourceSchema = z.enum(['ui', 'cli', 'internal']);
/**
 * Where a bot message came from, set by the caller. `remote` and `lane` are
 * reserved for the phone and delegation phases. Runs stored before the
 * column existed have none.
 */
export const BotRunChannelSchema = z.enum([
  'tab',
  'voice',
  'remote',
  'cli',
  'lane',
]);
/** True when `value` holds a C0 control character (U+0000-U+001F) or DEL. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
/** Opening text of the embedded `<file>` tag the chat path writes. */
const ATTACHMENT_TAG_OPENING = '<file path="';
/**
 * Files of a bot message: the bounds of a queued chat turn. The chat path
 * writes the path verbatim into the embedded `<file>` tag that bot memory
 * curation strips, so a path with a control character or with that tag's
 * opening text (which the strip pass never lets a path span) is refused.
 */
export const BotMessageFilesSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(CHAT_TURN_ATTACHMENT_LIMITS.maxFilePathLength)
      .refine(
        (value) => !hasControlCharacter(value),
        'File path must not contain control characters',
      )
      .refine(
        // With the quote the tag writer adds after the path, so a path that
        // ends in `<file path=` cannot complete the opening text either.
        (value) => !`${value}"`.includes(ATTACHMENT_TAG_OPENING),
        'File path must not contain an attachment tag',
      ),
  )
  .max(CHAT_TURN_ATTACHMENT_LIMITS.maxFiles);
/**
 * Inline images of a bot message: the chat shape and queued-turn bounds. The
 * media type must be one the chat path sends to the model
 * (`ALLOWED_IMAGE_MEDIA_TYPES`, after the same normalization), so a caller is
 * refused instead of told `success` for an image that would be dropped.
 */
export const BotMessageImagesSchema = z
  .array(
    z.strictObject({
      data: z
        .string()
        .min(1)
        .max(CHAT_TURN_ATTACHMENT_LIMITS.maxImageDataLength),
      mediaType: z
        .string()
        .min(1)
        .max(CHAT_TURN_ATTACHMENT_LIMITS.maxMediaTypeLength)
        .refine(
          (value) => toAllowedMediaType(value) !== null,
          'Unsupported image media type',
        ),
    }),
  )
  .max(CHAT_TURN_ATTACHMENT_LIMITS.maxImages);
export const BotRunPolicyModeSchema = z.enum(['ask', 'auto', 'deny']);
export const BotRunInitialLevelSchema = z.enum(['ask', 'yolo']);
/** Permission levels of a caller, lowest first (`plan` < `ask` < `auto-edit` < `yolo`). */
export const BotCallerLevelSchema = z.enum([
  'plan',
  'ask',
  'auto-edit',
  'yolo',
]);
/**
 * Limits of the session that delegated a run to a bot (G26). The stored
 * `level` is only an upper bound: the gate reads the caller's live level on
 * every tool call and uses the lower one.
 */
export const BotCallerCapSchema = z.strictObject({
  callerSessionId: TextSchema,
  level: BotCallerLevelSchema,
  /** Tool names the caller itself may not use; the bot may not either. */
  deny: z.array(TextSchema),
  /** True when a user can answer a prompt; false turns every ask into a deny. */
  attended: z.boolean(),
  /** Runtime kind of the caller; G26 accepts only `claude-sdk`. */
  callerRuntime: z.literal('claude-sdk').optional(),
});
export const BotRunPolicySnapshotSchema = z.strictObject({
  mode: BotRunPolicyModeSchema,
  initialLevel: BotRunInitialLevelSchema,
  allow: z.array(TextSchema),
  deny: z.array(TextSchema),
  hostDeny: z.array(TextSchema),
  noTools: z.boolean().optional(),
  /** True for a run that a caller delegated; it then needs `callerCap`. */
  delegated: z.boolean().optional(),
  /** Caller limits of a delegated run. Absent on a direct conversation. */
  callerCap: BotCallerCapSchema.optional(),
  /** When set, only these tools exist for the run (from an imported `tools:` list). */
  available: z.array(TextSchema).nullable().optional(),
});
export const BotResolvedConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  runtime: z.literal('claude-sdk'),
  providerId: IdentitySchema,
  model: ModelSchema,
  effort: EffortSchema.optional(),
  accountLabel: TextSchema.optional(),
  skills: z.array(BotSkillRefSchema),
  memoryScope: BotMemoryScopeSchema,
  policy: BotRunPolicySnapshotSchema,
});
/** Tokens and cost of one run; a field is null when the runtime did not report it. */
export const BotRunUsageSchema = z.strictObject({
  inputTokens: NonNegativeIntSchema.nullable(),
  outputTokens: NonNegativeIntSchema.nullable(),
  costUsd: z.number().nonnegative().finite().nullable(),
  /** `reported` by the runtime or `estimated` by Ptah; null with no cost. */
  costSource: z.enum(['reported', 'estimated']).nullable(),
});
export const BotRunSchema = z.strictObject({
  id: UuidSchema,
  sequence: NonNegativeIntSchema,
  kind: BotRunKindSchema,
  source: BotRunSourceSchema,
  /** Null for runs stored before the channel was recorded. */
  channel: BotRunChannelSchema.nullable().optional(),
  state: BotRunStateSchema,
  prompt: z.string().max(BOT_PROMPT_MAX_LENGTH),
  /** Client message id the run was submitted with (receipt lookups). */
  clientMessageId: TextSchema.optional(),
  botName: TextSchema,
  revision: RevisionSchema.nullable(),
  config: BotResolvedConfigSchema.nullable(),
  steersRunId: UuidSchema.nullable(),
  sessionId: TextSchema.nullable(),
  error: TextSchema.nullable(),
  queuedAt: TimestampSchema,
  startedAt: TimestampSchema.nullable(),
  endedAt: TimestampSchema.nullable(),
  /** Absent for runs stored before usage was recorded. */
  usage: BotRunUsageSchema.nullable().optional(),
});
export const BotSessionLinkStateSchema = z.enum([
  'candidate',
  'active',
  'superseded',
  'failed',
]);
export const BotSessionLinkSchema = z.strictObject({
  id: UuidSchema,
  ordinal: NonNegativeIntSchema,
  tabId: TextSchema,
  sessionId: TextSchema.nullable(),
  state: BotSessionLinkStateSchema,
  predecessorId: UuidSchema.nullable(),
  successorId: UuidSchema.nullable(),
  failure: TextSchema.nullable(),
  createdAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});
export const BotConversationPhaseSchema = z.enum([
  'idle',
  'working',
  'rolling-over',
]);
export const BotRolloverPromptSchema = z.strictObject({
  usedTokens: NonNegativeIntSchema,
  limitTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
/** Whether a bot can take new messages, as its stored record says. */
export const BotRecordStateSchema = z.enum(['enabled', 'disabled', 'archived']);
export const BotConversationSchema = z.strictObject({
  id: UuidSchema,
  botId: BotIdSchema,
  botName: TextSchema,
  workspaceRoot: TextSchema,
  phase: BotConversationPhaseSchema,
  currentRevision: RevisionSchema,
  activeRun: BotRunSchema.nullable(),
  queued: z.array(BotRunSchema),
  activeLink: BotSessionLinkSchema.nullable(),
  rolloverPrompt: BotRolloverPromptSchema.nullable(),
  lastRolloverFailure: TextSchema.nullable(),
  /** State of the bot when the snapshot was made. Absent from older hosts. */
  botState: BotRecordStateSchema.optional(),
});
export const BotMessageModeSchema = z.enum(['queue', 'steer', 'if-idle']);
export const BotRolloverOutcomeSchema = z.enum(['rolled-over', 'kept']);

const ConversationScopeParams = {
  botId: BotIdSchema,
  workspaceRoot: TextSchema,
};

export const BotsStartParamsSchema = z.strictObject(ConversationScopeParams);
export const BotsStartResultSchema = z.strictObject({
  conversation: BotConversationSchema,
});
export const BotsMessageParamsSchema = z.strictObject({
  ...ConversationScopeParams,
  prompt: PromptSchema,
  /** UUID, so a queued run is named by the same id in the chat queue. */
  clientMessageId: UuidSchema,
  mode: BotMessageModeSchema,
  files: BotMessageFilesSchema.optional(),
  images: BotMessageImagesSchema.optional(),
  /** The composer voice stage produced the prompt (channel `voice`). */
  voice: z.literal(true).optional(),
});
export const BotsMessageResultSchema = z.strictObject({
  run: BotRunSchema,
  conversation: BotConversationSchema,
});
export const BotsStopParamsSchema = z.strictObject(ConversationScopeParams);
export const BotsStopResultSchema = z.strictObject({
  stoppedRunId: UuidSchema.nullable(),
  cancelled: z.array(BotRunSchema),
  conversation: BotConversationSchema,
});
export const BotsStatusParamsSchema = z.strictObject(ConversationScopeParams);
export const BotsStatusResultSchema = z.strictObject({
  conversation: BotConversationSchema.nullable(),
});
export const BotsRolloverParamsSchema = z.strictObject(ConversationScopeParams);
export const BotsRolloverResultSchema = z.strictObject({
  conversation: BotConversationSchema,
  outcome: BotRolloverOutcomeSchema,
  reason: TextSchema.optional(),
});
export const BotsRunsParamsSchema = z.strictObject({
  ...ConversationScopeParams,
  cursor: TextSchema.optional(),
  limit: z.number().int().positive().max(BOT_RUNS_MAX_LIMIT).optional(),
});
export const BotsRunsResultSchema = z.strictObject({
  runs: z.array(BotRunSchema),
  links: z.array(BotSessionLinkSchema),
  nextCursor: TextSchema.nullable(),
});
/**
 * Opens the bot tab: gets or creates the direct conversation and its active
 * session link. The link's `tabId` names the renderer tab; no turn starts.
 */
export const BotsOpenParamsSchema = z.strictObject(ConversationScopeParams);
export const BotsOpenResultSchema = z.strictObject({
  conversation: BotConversationSchema,
  tabId: TextSchema,
});
/** Cancels one queued run; a run that is no longer queued is left unchanged. */
export const BotsWithdrawParamsSchema = z.strictObject({
  ...ConversationScopeParams,
  runId: UuidSchema,
});
export const BotsWithdrawResultSchema = z.strictObject({
  withdrawn: z.boolean(),
  conversation: BotConversationSchema,
});
/** Turns one queued run into the steering run ("send now"), same run id. */
export const BotsPromoteToSteerParamsSchema = z.strictObject({
  ...ConversationScopeParams,
  runId: UuidSchema,
});
export const BotsPromoteToSteerResultSchema = z.strictObject({
  promoted: z.boolean(),
  conversation: BotConversationSchema,
});
/** Push event sent with a fresh snapshot after every conversation change. */
export const BOTS_CONVERSATION_CHANGED_EVENT =
  'bots:conversation-changed' as const;
export const BotsConversationChangedEventSchema = z.strictObject({
  conversation: BotConversationSchema,
});
/** Push event sent after every successful change of an existing bot record. */
export const BOTS_BOT_CHANGED_EVENT = 'bots:bot-changed' as const;
export const BotsBotChangedEventSchema = z.strictObject({
  botId: BotIdSchema,
  state: z.enum([...BotRecordStateSchema.options, 'deleted']),
});
export const BotTranscriptRoleSchema = z.enum(['user', 'assistant']);
export const BotTranscriptEntrySchema = z.strictObject({
  runId: UuidSchema,
  role: BotTranscriptRoleSchema,
  text: z.string().max(BOT_TRANSCRIPT_TEXT_MAX_LENGTH),
  timestamp: TimestampSchema,
  truncated: z.boolean().optional(),
});
export const BotsTranscriptParamsSchema = z.strictObject({
  ...ConversationScopeParams,
  runId: UuidSchema.optional(),
  linkId: UuidSchema.optional(),
  cursor: TextSchema.optional(),
  limit: z.number().int().positive().max(BOT_TRANSCRIPT_MAX_LIMIT).optional(),
});
export const BotsTranscriptResultSchema = z.strictObject({
  entries: z.array(BotTranscriptEntrySchema),
  nextCursor: TextSchema.nullable(),
  /**
   * True when a linked session history could not be read, so some replies
   * may be missing. The client keeps the read eligible for a retry.
   */
  incomplete: z.boolean().optional(),
});

/** DTO catalogue for bot conversation RPC methods (wired in B6). */
export const BotsConversationRpcSchemas = {
  'bots:start': {
    params: BotsStartParamsSchema,
    result: BotsStartResultSchema,
  },
  'bots:message': {
    params: BotsMessageParamsSchema,
    result: BotsMessageResultSchema,
  },
  'bots:stop': {
    params: BotsStopParamsSchema,
    result: BotsStopResultSchema,
  },
  'bots:status': {
    params: BotsStatusParamsSchema,
    result: BotsStatusResultSchema,
  },
  'bots:rollover': {
    params: BotsRolloverParamsSchema,
    result: BotsRolloverResultSchema,
  },
  'bots:runs': {
    params: BotsRunsParamsSchema,
    result: BotsRunsResultSchema,
  },
  'bots:transcript': {
    params: BotsTranscriptParamsSchema,
    result: BotsTranscriptResultSchema,
  },
  'bots:open': {
    params: BotsOpenParamsSchema,
    result: BotsOpenResultSchema,
  },
} as const;
