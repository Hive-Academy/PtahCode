import { z } from 'zod';
import {
  ClientFrameSchema,
  EventFrameSchema,
  ResultFrameSchema,
  ErrorFrameSchema,
  ControlFrameSchema,
  HistoryMarkSchema,
  WORKER_LIMITS,
  FRAME_VERSION,
  CAPTURED_EVENT_TYPES,
  WORKER_RECORD_SCHEMAS,
} from './frames';
import {
  HistoryEventSchema,
  IdSchema,
  CursorSchema,
  SessionSchema,
  AttachSchema,
  LiveSchema,
  QuestionCardSchema,
  PermissionCardSchema,
  CapacitySchema,
  RefSchema,
  WorkPageSchema,
  FailureSchema,
  V2_METHOD_SCHEMAS,
  ADMIN2_METHOD_SCHEMAS,
  type Profile,
} from './chat-profile';

export const HistoryLimits = Object.freeze({
  frameBytes: WORKER_LIMITS.maxPayloadBytes,
  totalBytes: 16777216,
  timeoutMs: 30000,
  pages: 256,
  activePerSocket: 2,
} as const);
export type HistoryLimits = typeof HistoryLimits;
export const ClientInbound = Object.freeze({
  normalBytes: HistoryLimits.frameBytes,
  authenticatedV1HistoryBytes: 8388608,
} as const);
export type ClientInbound = typeof ClientInbound;

const bytes = (text: string) => new TextEncoder().encode(text).length;
function fitsFrame(value: unknown) {
  return bytes(JSON.stringify(value)) <= HistoryLimits.frameBytes;
}
const counter = CursorSchema.shape.afterSeq;
const head = SessionSchema.extend({
  requestId: ClientFrameSchema.shape.id,
  snapshotId: IdSchema,
  watermark: CursorSchema,
  pages: counter.min(1).max(HistoryLimits.pages),
  eventCount: counter,
});
const baseline = head.extend({
  source: z.literal('baseline'),
  seq: EventFrameSchema.shape.seq,
  ts: EventFrameSchema.shape.ts,
  historyMark: HistoryMarkSchema.strict(),
});
const snapshot = head.extend({
  source: z.literal('snapshot'),
  live: z.literal(false),
  drivenBy: AttachSchema.options[1].shape.drivenBy,
});
type Header = z.infer<typeof baseline> | z.infer<typeof snapshot>;
function validHead(h: Header) {
  return (
    (h.source === 'baseline'
      ? h.watermark.afterSeq === h.seq
      : h.watermark.afterSeq === 0) && h.pages <= Math.max(1, h.eventCount)
  );
}
export const HistoryHeadSchema = z
  .discriminatedUnion('source', [baseline, snapshot])
  .refine(validHead);
export type HistoryHead = z.infer<typeof HistoryHeadSchema>;
const pageFields = {
  v: z.literal(FRAME_VERSION),
  kind: z.literal('history'),
  index: counter,
  events: z.array(HistoryEventSchema).readonly(),
};
export const HistoryPageSchema = z
  .discriminatedUnion('source', [
    baseline.extend(pageFields),
    snapshot.extend(pageFields),
  ])
  .refine(validHead)
  .refine(
    (p) =>
      p.index < p.pages &&
      (p.events.length === 0
        ? p.eventCount === 0
        : p.events.length <= p.eventCount - (p.pages - 1)) &&
      (p.pages !== 1 || p.events.length === p.eventCount),
  )
  .refine((p) =>
    p.events.every(
      (e) => e.sessionId === undefined || e.sessionId === p.sessionId,
    ),
  )
  .refine(fitsFrame);
export type HistoryPage = z.infer<typeof HistoryPageSchema>;

export const HistoryErrorSchema = z.strictObject({
  v: z.literal(FRAME_VERSION),
  kind: z.literal('history-error'),
  requestId: head.shape.requestId,
  sessionId: IdSchema,
  watermark: CursorSchema,
  code: z.enum(['TOO_LARGE', 'FAILED']),
});
export type HistoryError = z.infer<typeof HistoryErrorSchema>;

export function matchesHistoryHead(a: HistoryHead, b: HistoryHead): boolean {
  return (
    a.requestId === b.requestId &&
    a.snapshotId === b.snapshotId &&
    a.workspaceId === b.workspaceId &&
    a.sessionId === b.sessionId &&
    a.pages === b.pages &&
    a.eventCount === b.eventCount &&
    a.watermark.epoch === b.watermark.epoch &&
    a.watermark.afterSeq === b.watermark.afterSeq &&
    (a.source === 'baseline' && b.source === 'baseline'
      ? a.seq === b.seq &&
        a.ts === b.ts &&
        a.historyMark.count === b.historyMark.count &&
        a.historyMark.lastEventId === b.historyMark.lastEventId
      : a.source === 'snapshot' &&
        b.source === 'snapshot' &&
        a.drivenBy === b.drivenBy)
  );
}
export const HistoryPagesSchema = z
  .array(HistoryPageSchema)
  .min(1)
  .max(HistoryLimits.pages)
  .refine((pages) => {
    const first = pages[0];
    return (
      first !== undefined &&
      pages.length === first.pages &&
      pages.every((p, i) => p.index === i && matchesHistoryHead(first, p)) &&
      pages.reduce((n, p) => n + p.events.length, 0) === first.eventCount &&
      pages.reduce((n, p) => n + bytes(JSON.stringify(p)), 0) <=
        HistoryLimits.totalBytes
    );
  });
const [logAttach, snapshotAttach] = AttachSchema.options;
export const WireAttachSchema = z
  .discriminatedUnion('mode', [
    logAttach,
    snapshotAttach.extend({
      history: snapshot.refine(validHead),
      events: snapshotAttach.shape.events.max(0),
    }),
  ])
  .refine((a) => a.mode === 'log' || a.drivenBy === a.history.drivenBy);
export type WireAttach = z.infer<typeof WireAttachSchema>;
export type HistoryWire = HistoryPage | HistoryError | WireAttach;

const recordShapes = [
  z.strictObject({
    type: z.enum(['worker:settings.confirmed', 'worker:planning.changed']),
    payload: LiveSchema,
  }),
  z.strictObject({
    type: z.enum(['worker:question.request', 'worker:question.outcome']),
    payload: QuestionCardSchema,
  }),
  z.strictObject({
    type: z.literal('worker:permission.outcome'),
    payload: PermissionCardSchema,
  }),
] as const;
export const Record2Schema = z.discriminatedUnion('type', recordShapes);
export type Record2 = z.infer<typeof Record2Schema>;
const event = EventFrameSchema.strict();
export const EventFrame2Schema = z
  .union([
    event.extend(recordShapes[0].shape),
    event.extend(recordShapes[1].shape),
    event.extend(recordShapes[2].shape),
    event.extend({ type: z.enum(CAPTURED_EVENT_TYPES) }),
    event.extend({
      type: z.literal('worker:history-mark'),
      payload: WORKER_RECORD_SCHEMAS['worker:history-mark']
        .strict()
        .extend({ historyMark: HistoryMarkSchema.strict() }),
    }),
    event.extend({
      type: z.enum([
        'worker:turn.begin',
        'worker:turn.end',
        'worker:turn.interrupted',
      ]),
      payload: WORKER_RECORD_SCHEMAS['worker:turn.begin'].strict(),
    }),
    event.extend({
      type: z.literal('worker:permission.answered'),
      payload: WORKER_RECORD_SCHEMAS['worker:permission.answered'].strict(),
    }),
  ])
  .refine(fitsFrame);
const ctl = ControlFrameSchema.strict();
export const Push2Schema = z.discriminatedUnion('type', [
  ctl.extend({
    type: z.literal('work.changed'),
    payload: WorkPageSchema.pick({ epoch: true, revision: true }).extend({
      ref: RefSchema,
    }),
  }),
  ctl.extend({ type: z.literal('capacity.changed'), payload: CapacitySchema }),
]);
export type Push2 = z.infer<typeof Push2Schema>;
const methods = {
  ...V2_METHOD_SCHEMAS,
  ...ADMIN2_METHOD_SCHEMAS,
  'session.attach': {
    params: V2_METHOD_SCHEMAS['session.attach'].params,
    result: WireAttachSchema,
  },
};
const meta = z.strictObject({ now: z.number() });
const errorReply = ErrorFrameSchema.strict().extend({
  error: FailureSchema,
  meta,
});
export function request2Schema<K extends keyof typeof methods>(method: K) {
  return ClientFrameSchema.strict()
    .extend({ method: z.literal(method), params: methods[method].params })
    .refine(fitsFrame);
}
export function reply2Schema<K extends keyof typeof methods>(method: K) {
  return z
    .discriminatedUnion('ok', [
      ResultFrameSchema.strict().extend({
        result: methods[method].result,
        meta,
      }),
      errorReply,
    ])
    .refine(
      (frame) =>
        !frame.ok ||
        !('history' in frame.result) ||
        frame.result.history.requestId === frame.id,
    )
    .refine(fitsFrame);
}
export function parseProfile2Frame<T>(
  profile: Profile,
  schema: z.ZodType<T>,
  text: string,
): T {
  if (profile !== 2) throw new Error('Profile 2 required');
  if (
    text.length > HistoryLimits.frameBytes ||
    bytes(text) > HistoryLimits.frameBytes
  )
    throw new Error('Frame exceeds byte limit');
  const input: unknown = JSON.parse(text);
  return schema.parse(input);
}

/** Count the received text before parsing, including whitespace and escaped characters. */
export function parseHistoryPages(
  profile: Profile,
  frames: readonly string[],
): readonly HistoryPage[] {
  if (frames.length < 1 || frames.length > HistoryLimits.pages)
    throw new Error('Invalid history page count');
  let total = 0;
  const pages = frames.map((text) => {
    if (text.length > HistoryLimits.frameBytes)
      throw new Error('Frame exceeds byte limit');
    total += bytes(text);
    if (total > HistoryLimits.totalBytes)
      throw new Error('History exceeds byte limit');
    return parseProfile2Frame(profile, HistoryPageSchema, text);
  });
  return HistoryPagesSchema.parse(pages);
}
