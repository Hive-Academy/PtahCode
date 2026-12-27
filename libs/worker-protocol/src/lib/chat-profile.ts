import { z } from 'zod';
import { WORKER_METHOD_SCHEMAS as legacy } from './methods';
import {
  BackgroundTaskSnapshotEntrySchema,
  SdkBackgroundTaskSummarySchema,
  SdkSessionCronSummarySchema,
  SdkTurnFailedPayloadSchema,
  TurnStallNoticeSchema,
} from '@ptah-extension/shared/schemas';
import { FlatStreamEventSchema, EventFrameSchema } from './frames';

export type Profile = 1 | 2;
export const IdSchema =
  legacy['session.detach'].params.shape.sessionId.brand<'WorkerIdValue'>();
export type Id = z.infer<typeof IdSchema>;
const counter = z.number().int().nonnegative();
const positive = z.number().int().positive();
const empty = z.strictObject({});
export const ScopeSchema = z.strictObject({ workspaceId: IdSchema });
export const SessionSchema = ScopeSchema.extend({ sessionId: IdSchema });
export const RefSchema = ScopeSchema.extend({
  workId: IdSchema,
  generation: counter,
});
export const CursorSchema = z.strictObject({
  epoch: EventFrameSchema.shape.epoch,
  afterSeq: counter,
});
export const ModeSchema = z.enum(['ask', 'auto-edit', 'plan', 'yolo']);
export const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const questionMs = positive.nullable();
export const WaitSchema = z.strictObject({
  questionMs,
  hookMs: positive.max(3570000),
});
export const PickedSchema = z.strictObject({
  mode: ModeSchema,
  model: z.string().min(1),
  effort: EffortSchema.nullable(),
  catalogRevision: counter,
});
export const ActorSchema = z.strictObject({
  mine: z.boolean(),
  displayName: z.string(),
});
export const LiveSchema = z.strictObject({
  generation: counter,
  revision: counter,
  confirmed: PickedSchema,
  planning: z.boolean(),
  changedBy: ActorSchema.nullable(),
});
export const LockSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['free', 'unknown']) }),
  z.strictObject({ state: z.literal('held'), holder: z.string() }),
]);
export const PermissionSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.enum(['allow', 'always']) }),
  z.strictObject({
    decision: z.literal('deny'),
    reason: z.string().optional(),
  }),
]);
export const AnswersSchema = z.record(z.string(), z.string());
export const QuestionSchema = z.strictObject({
  question: z.string(),
  header: z.string(),
  multiSelect: z.boolean(),
  options: z
    .array(z.strictObject({ label: z.string(), description: z.string() }))
    .readonly(),
});
const outcomeBase = z.strictObject({
  by: ActorSchema,
  operationId: IdSchema.nullable(),
  source: z.enum(['client', 'engine', 'operator', 'rule', 'system']),
});
export const OutcomeSchema = z.discriminatedUnion('kind', [
  outcomeBase.extend({
    kind: z.literal('permission'),
    value: PermissionSchema,
  }),
  outcomeBase.extend({ kind: z.literal('question'), answers: AnswersSchema }),
  outcomeBase.extend({
    kind: z.enum(['cancelled', 'unknown', 'overflow', 'expired']),
    reason: z.string(),
  }),
]);
const cardBase = RefSchema.extend({
  requestId: IdSchema,
  deadline: z.number().nullable(),
  cause: z.enum(['hook', 'legacy', 'cli', 'route', 'question']).nullable(),
  outcome: OutcomeSchema.nullable(),
});
export const PermissionCardSchema = cardBase.extend({
  kind: z.literal('permission'),
  tool: z.string(),
  argumentsJson: z.string(),
  always: z.boolean(),
});
export const QuestionCardSchema = cardBase.extend({
  kind: z.literal('question'),
  questions: z.array(QuestionSchema).readonly(),
  answerable: z.boolean(),
});
export const CardSchema = z.discriminatedUnion('kind', [
  PermissionCardSchema,
  QuestionCardSchema,
]);
export const WorkSchema = RefSchema.extend({
  sessionId: IdSchema.nullable(),
  turnId: IdSchema,
  operationId: IdSchema,
  initiator: ActorSchema.nullable(),
  origin: z.enum(['chat', 'legacy', 'operator']),
  stopOwnership: z.enum(['container', 'recorded-tree', 'unconfirmed']),
  revision: counter,
  title: z.string(),
  live: LiveSchema.nullable(),
  wait: WaitSchema,
  lock: LockSchema,
  state: z.enum([
    'starting',
    'running',
    'waiting',
    'background',
    'sleeping',
    'stopping',
    'ended',
    'failed',
    'interrupted',
    'unknown',
  ]),
  cards: z.array(CardSchema).readonly(),
  reason: z.string().nullable(),
});
export const CapacitySchema = z.strictObject({
  limit: counter,
  used: counter,
  revision: counter,
});
export const CatalogSchema = z.strictObject({
  revision: counter,
  defaultModel: z.string().nullable(),
  models: z
    .array(
      z.strictObject({
        id: IdSchema,
        label: z.string(),
        efforts: z.array(EffortSchema).readonly(),
        defaultEffort: EffortSchema.nullable(),
      }),
    )
    .readonly(),
});
export const FailureSchema = z.strictObject({
  code: z.enum([
    'FULL',
    'PRESSURE',
    'CLOSING',
    'TURN_IN_FLIGHT',
    'HELD',
    'LOCK_UNKNOWN',
    'STALE',
    'UNSUPPORTED',
    'NOT_PERMITTED',
    'ALREADY_ANSWERED',
    'EXPIRED',
    'NOT_FOUND',
    'INVALID_PARAMS',
    'ID_CONFLICT',
    'SETTINGS_REFUSED',
    'STOP_FAILED',
    'STORAGE',
    'HISTORY_TOO_LARGE',
    'HISTORY_FAILED',
  ]),
  reason: z.string(),
  capacity: CapacitySchema.optional(),
});
const receipt = z.strictObject({ operationId: IdSchema });
export const ReceiptSchema = z.discriminatedUnion('state', [
  receipt.extend({ state: z.literal('refused'), error: FailureSchema }),
  receipt.extend({ state: z.literal('unknown'), work: RefSchema.nullable() }),
  receipt.extend({
    state: z.enum(['accepted', 'submitted', 'ended']),
    work: RefSchema,
    sessionId: IdSchema.nullable(),
  }),
  receipt.extend({
    state: z.literal('applied'),
    result: z.union([LiveSchema, WorkSchema, CardSchema, CapacitySchema]),
  }),
]);
export const CommandSchema = z.strictObject({
  operationId: IdSchema,
  controllerId: IdSchema,
});
export const TurnSchema = CommandSchema.extend({
  ...ScopeSchema.shape,
  prompt: legacy['session.start'].params.shape.prompt,
  wait: WaitSchema,
  settings: PickedSchema,
});
export const PageSchema = z.strictObject({ cursor: IdSchema.optional() });
export const WorkPageSchema = z.strictObject({
  epoch: CursorSchema.shape.epoch,
  revision: counter,
  items: z.array(WorkSchema).readonly(),
  next: IdSchema.nullable(),
});
// The released validator checks required fields and preserves renderer extensions.
// Profile 2 also closes each member and validates its optional renderer fields.
const checked = z.unknown();
const optionalText = z.string().optional();
const optionalNumber = z.number().optional();
const flatBase = z.strictObject({
  id: checked,
  eventType: checked,
  timestamp: checked,
  messageId: checked,
  sessionId: optionalText,
  source: optionalText,
  parentToolUseId: optionalText,
  toolCallId: optionalText,
  blockIndex: optionalNumber,
});
const agentLabels = {
  agentId: optionalText,
  workflowRunId: optionalText,
  workflowName: optionalText,
};
const usage = z.strictObject({ input: z.number(), output: z.number() });
const members = {
  message_start: flatBase.extend({
    role: checked,
    clientMessageId: optionalText,
    steeredText: optionalText,
    attachmentNames: z.array(z.string()).readonly().optional(),
    promptBoundary: z.enum(['delivered', 'steered']).optional(),
    imageCount: optionalNumber,
    inboundPeer: z
      .strictObject({ label: z.string(), beforeClientMessageId: optionalText })
      .optional(),
  }),
  text_delta: flatBase.extend({ delta: checked }),
  thinking_start: flatBase,
  thinking_delta: flatBase.extend({ delta: checked, signature: optionalText }),
  tool_start: flatBase.extend({
    toolName: checked,
    isTaskTool: checked,
    toolInput: z.record(z.string(), z.unknown()).optional(),
    agentType: optionalText,
    agentDescription: optionalText,
    agentPrompt: optionalText,
  }),
  tool_delta: flatBase.extend({ delta: checked }),
  tool_result: flatBase.extend({
    output: checked,
    isError: checked,
    isPermissionRequest: z.boolean().optional(),
  }),
  agent_start: flatBase.extend({
    ...agentLabels,
    agentType: checked,
    agentDescription: optionalText,
    agentPrompt: optionalText,
    teammateName: optionalText,
    taskId: optionalText,
  }),
  message_complete: flatBase.extend({
    stopReason: optionalText,
    tokenUsage: usage.extend({ contextTokens: optionalNumber }).optional(),
    cost: z.number().nullable().optional(),
    duration: optionalNumber,
    model: optionalText,
  }),
  message_delta: flatBase.extend({ tokenUsage: usage }),
  signature_delta: flatBase.extend({ signature: checked }),
  compaction_start: flatBase.extend({ trigger: checked, preTokens: checked }),
  compaction_complete: flatBase.extend({
    trigger: checked,
    boundaryId: optionalText,
    measurement: z
      .strictObject({
        source: z.literal('sdk-compact-metadata'),
        boundaryId: z.string(),
        preTokens: z.number(),
        postTokens: z.number(),
      })
      .optional(),
    idleCompaction: z.strictObject({ preTokens: z.number() }).optional(),
    preTokens: optionalNumber,
    postTokens: optionalNumber,
    durationMs: optionalNumber,
  }),
  background_agent_started: flatBase.extend({
    agentType: checked,
    agentDescription: optionalText,
    agentId: optionalText,
    teammateName: optionalText,
    outputFilePath: optionalText,
    tabId: optionalText,
  }),
  background_agent_completed: flatBase.extend({
    agentId: checked,
    agentType: optionalText,
    status: z.enum(['completed', 'failed']).optional(),
    result: optionalText,
    cost: optionalNumber,
    duration: optionalNumber,
    tabId: optionalText,
  }),
  background_agent_stopped: flatBase.extend({
    agentId: checked,
    agentType: optionalText,
    tabId: optionalText,
    stoppedBy: z.literal('budget-monitor').optional(),
    reason: optionalText,
  }),
  background_tasks_snapshot: flatBase.extend({
    tasks: z.array(
      z.strictObject({
        taskId: checked,
        taskType: checked,
        description: checked,
        status: checked,
        command: optionalText,
      }),
    ),
  }),
  agent_progress: flatBase.extend({
    ...agentLabels,
    taskId: checked,
    description: checked,
    summary: optionalText,
    lastToolName: optionalText,
    totalTokens: checked,
    toolUses: checked,
    durationMs: checked,
  }),
  agent_status: flatBase.extend({
    ...agentLabels,
    taskId: optionalText,
    status: checked,
    description: optionalText,
    errorMessage: optionalText,
    native: z
      .strictObject({
        provider: checked,
        agentThreadId: checked,
        activityId: checked,
        cycleId: checked,
        cycleOrdinal: checked,
        kind: checked,
      })
      .optional(),
  }),
  agent_completed: flatBase.extend({
    ...agentLabels,
    taskId: checked,
    status: checked,
    summary: checked,
    outputFile: checked,
    stoppedBy: z.literal('budget-monitor').optional(),
    totalTokens: optionalNumber,
    toolUses: optionalNumber,
    durationMs: optionalNumber,
  }),
  turn_state: flatBase.extend({
    phase: checked,
    revision: counter,
    backgroundTasks: z.array(SdkBackgroundTaskSummarySchema.strict()),
    sessionCrons: z.array(SdkSessionCronSummarySchema.strict()),
    terminalReason: SdkTurnFailedPayloadSchema.shape.terminalReason,
    stopCause: SdkTurnFailedPayloadSchema.shape.stopCause,
    lastAssistantMessage: z.string().nullable().optional(),
    error: SdkTurnFailedPayloadSchema.shape.error.optional(),
    consumedClientMessageId: optionalText,
    retirementOnly: z.boolean().optional(),
    backgroundWorking: z.boolean().optional(),
    stallNotice: TurnStallNoticeSchema.strict().nullable().optional(),
    generatingTasks: z
      .array(BackgroundTaskSnapshotEntrySchema.strict())
      .optional(),
  }),
} satisfies Record<
  z.infer<typeof FlatStreamEventSchema>['eventType'],
  z.ZodType
>;
export const HistoryEventSchema = FlatStreamEventSchema.refine(
  (e) => members[e.eventType].safeParse(e).success,
);
const [log, snapshot] = legacy['session.attach'].result.options;
const attachFields = {
  lock: LockSchema,
  liveState: LiveSchema.nullable(),
  work: z.array(WorkSchema).readonly(),
  outcomes: z.array(CardSchema).readonly(),
  watermark: counter,
  next: IdSchema.nullable(),
};
export const AttachSchema = z.discriminatedUnion('mode', [
  log.strict().extend(attachFields),
  snapshot
    .strict()
    .extend({ ...attachFields, events: z.array(HistoryEventSchema) }),
]);
const commandRef = CommandSchema.extend(RefSchema.shape);
function method<P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
) {
  return { params, result };
}

export const PROFILE2_INHERITED_METHOD_SCHEMAS = {
  hello: legacy.hello,
  auth: legacy.auth,
  'pair.exchange': legacy['pair.exchange'],
  'machine.info': legacy['machine.info'],
  'workspaces.list': legacy['workspaces.list'],
  'sessions.list': legacy['sessions.list'],
  'token.revokeSelf': legacy['token.revokeSelf'],
};
export const V2_METHOD_SCHEMAS = {
  'controller.bind': method(
    z.strictObject({ controllerId: IdSchema }),
    z.strictObject({ bound: z.literal(true) }),
  ),
  'session.start': method(TurnSchema, ReceiptSchema),
  'session.continue': method(
    TurnSchema.extend(SessionSchema.shape),
    ReceiptSchema,
  ),
  'session.attach': method(
    SessionSchema.extend({
      ...PageSchema.shape,
      cursorPosition: CursorSchema.optional(),
    }),
    AttachSchema,
  ),
  'session.detach': method(SessionSchema, empty),
  'models.list': method(ScopeSchema, CatalogSchema),
  'session.mode.set': method(
    CommandSchema.extend({
      target: z.union([RefSchema, SessionSchema]),
      revision: counter,
      mode: ModeSchema,
    }),
    ReceiptSchema,
  ),
  'operation.get': method(
    CommandSchema.extend({ workspaceId: IdSchema.nullable() }),
    ReceiptSchema,
  ),
  'work.list': method(PageSchema, WorkPageSchema),
  'work.watch': method(
    WorkPageSchema.pick({ epoch: true, revision: true }),
    WorkPageSchema,
  ),
  'work.get': method(RefSchema, WorkSchema),
  'work.policy.set': method(commandRef.extend({ questionMs }), ReceiptSchema),
  'work.stop': method(commandRef, ReceiptSchema),
  'permission.respond': method(
    commandRef.extend({ requestId: IdSchema, value: PermissionSchema }),
    ReceiptSchema,
  ),
  'question.respond': method(
    commandRef.extend({ requestId: IdSchema, answers: AnswersSchema }),
    ReceiptSchema,
  ),
  'capacity.get': method(empty, CapacitySchema),
  'capacity.set': method(
    CommandSchema.extend({ limit: counter }),
    ReceiptSchema,
  ),
};
export const ADMIN2_METHOD_SCHEMAS = {
  'admin.work.list': method(PageSchema, WorkPageSchema),
  'admin.work.stop': method(
    commandRef.extend({ force: z.boolean().optional() }),
    ReceiptSchema,
  ),
  'admin.grants.revoke': method(
    z.strictObject({ tokenId: IdSchema }),
    z.strictObject({
      revoked: z.boolean(),
      remaining: z.array(RefSchema).readonly(),
    }),
  ),
};
type MethodMap<
  S extends Record<string, { params: z.ZodType; result: z.ZodType }>,
> = { [K in keyof S]: [z.infer<S[K]['params']>, z.infer<S[K]['result']>] };
export type V2 = MethodMap<typeof V2_METHOD_SCHEMAS>;
export type Admin2 = MethodMap<typeof ADMIN2_METHOD_SCHEMAS>;
export type Result2<K extends keyof V2> =
  { ok: true; result: V2[K][1] } | { ok: false; error: Failure };
export function decodeV2<K extends keyof V2>(
  method: K,
  data: unknown,
): V2[K][0];
export function decodeV2(method: keyof V2, data: unknown) {
  return V2_METHOD_SCHEMAS[method].params.parse(data);
}
export type Scope = Readonly<z.infer<typeof ScopeSchema>>;
export type Session = Readonly<z.infer<typeof SessionSchema>>;
export type Ref = Readonly<z.infer<typeof RefSchema>>;
export type Mode = Readonly<z.infer<typeof ModeSchema>>;
export type Effort = Readonly<z.infer<typeof EffortSchema>>;
export type Wait = Readonly<z.infer<typeof WaitSchema>>;
export type Picked = Readonly<z.infer<typeof PickedSchema>>;
export type Actor = Readonly<z.infer<typeof ActorSchema>>;
export type Live = Readonly<z.infer<typeof LiveSchema>>;
export type Lock = Readonly<z.infer<typeof LockSchema>>;
export type Permission = Readonly<z.infer<typeof PermissionSchema>>;
export type Answers = Readonly<z.infer<typeof AnswersSchema>>;
export type Question = Readonly<z.infer<typeof QuestionSchema>>;
export type Outcome = Readonly<z.infer<typeof OutcomeSchema>>;
export type Card = Readonly<z.infer<typeof CardSchema>>;
export type Work = Readonly<z.infer<typeof WorkSchema>>;
export type Capacity = Readonly<z.infer<typeof CapacitySchema>>;
export type Catalog = Readonly<z.infer<typeof CatalogSchema>>;
export type Failure = Readonly<z.infer<typeof FailureSchema>>;
export type Receipt = Readonly<z.infer<typeof ReceiptSchema>>;
export type Cursor = Readonly<z.infer<typeof CursorSchema>>;
export type Page = Readonly<z.infer<typeof PageSchema>>;
export type WorkPage = Readonly<z.infer<typeof WorkPageSchema>>;
export type Attach = Readonly<z.infer<typeof AttachSchema>>;
export type Command = Readonly<z.infer<typeof CommandSchema>>;
export type Turn = Readonly<z.infer<typeof TurnSchema>>;
