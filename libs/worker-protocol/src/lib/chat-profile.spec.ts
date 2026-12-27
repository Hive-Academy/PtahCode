import {
  V2_METHOD_SCHEMAS,
  ADMIN2_METHOD_SCHEMAS,
  FailureSchema,
  HistoryEventSchema,
  ReceiptSchema,
  WaitSchema,
  WorkSchema,
  decodeV2,
  type V2,
  type Admin2,
} from './chat-profile';
import { request2Schema, reply2Schema } from './chat-frames';
import { SUPPORTED_PROTOCOL_RANGE } from './version';
const scope = { workspaceId: 'ws' };
const ref = { ...scope, workId: 'work', generation: 1 };
const session = { ...scope, sessionId: 's' };
const command = { operationId: 'op', controllerId: 'ctrl' };
const settings = {
  mode: 'ask',
  model: 'model',
  effort: null,
  catalogRevision: 0,
};
const wait = { hookMs: 1, questionMs: null };
const turn = { ...command, ...scope, settings, wait, prompt: 'hi' };
const work = {
  ...ref,
  sessionId: null,
  turnId: 'turn',
  operationId: 'op',
  initiator: null,
  origin: 'chat',
  stopOwnership: 'container',
  revision: 1,
  title: 'title',
  live: null,
  wait,
  lock: { state: 'free' },
  state: 'starting',
  cards: [],
  reason: null,
};
const receipt = {
  state: 'accepted',
  operationId: 'op',
  work: ref,
  sessionId: null,
};
const capacity = { used: 0, limit: 1, revision: 1 };
const page = { epoch: 'e', revision: 1, items: [work], next: null };
const attach = {
  mode: 'log',
  epoch: 'e',
  fromSeq: 0,
  headSeq: 0,
  work: [],
  outcomes: [],
  watermark: 0,
  next: null,
  lock: { state: 'free' },
  liveState: null,
};
const cases = {
  'controller.bind': [{ controllerId: 'ctrl' }, { bound: true }],
  'session.start': [turn, receipt],
  'session.continue': [{ ...turn, ...session }, receipt],
  'session.attach': [session, attach],
  'session.detach': [session, {}],
  'models.list': [scope, { revision: 0, defaultModel: null, models: [] }],
  'session.mode.set': [
    { ...command, target: session, mode: 'auto-edit', revision: 1 },
    receipt,
  ],
  'operation.get': [{ ...command, workspaceId: null }, receipt],
  'work.list': [{}, page],
  'work.watch': [{ epoch: 'e', revision: 1 }, page],
  'work.get': [ref, work],
  'work.policy.set': [{ ...command, ...ref, questionMs: null }, receipt],
  'work.stop': [{ ...command, ...ref }, receipt],
  'permission.respond': [
    { ...command, ...ref, requestId: 'r', value: { decision: 'always' } },
    receipt,
  ],
  'question.respond': [
    { ...command, ...ref, requestId: 'r', answers: { key: 'answer' } },
    receipt,
  ],
  'capacity.get': [{}, capacity],
  'capacity.set': [{ ...command, limit: 2 }, receipt],
  'admin.work.list': [{}, page],
  'admin.work.stop': [{ ...command, ...ref, force: true }, receipt],
  'admin.grants.revoke': [
    { tokenId: 't' },
    { revoked: true, remaining: [ref] },
  ],
} satisfies Record<keyof V2 | keyof Admin2, [object, object]>;
describe('profile 2 method table', () => {
  function check<K extends keyof typeof cases>(method: K) {
    const [params, result] = cases[method];
    const req = { v: 1, kind: 'req', id: 'id', method, params };
    const reply = {
      v: 1,
      kind: 'res',
      id: 'id',
      ok: true,
      result,
      meta: { now: 1 },
    };
    expect(request2Schema(method).parse(req)).toEqual(req);
    expect(reply2Schema(method).parse(reply)).toEqual(reply);
    expect(
      request2Schema(method).safeParse({
        ...req,
        params: { ...params, extra: true },
      }).success,
    ).toBe(false);
    expect(
      reply2Schema(method).safeParse({
        ...reply,
        result: { ...result, extra: true },
      }).success,
    ).toBe(false);
  }
  for (const key in cases) {
    if (isMethod(key)) it(key, () => check(key));
  }
  function isMethod(key: string): key is keyof typeof cases {
    return Object.prototype.hasOwnProperty.call(cases, key);
  }
  it('isolates roles and keeps negotiation at 1', () => {
    expect(SUPPORTED_PROTOCOL_RANGE).toEqual({ min: 1, max: 1 });
    expect(V2_METHOD_SCHEMAS).not.toHaveProperty(['session.stop']);
    expect(
      V2_METHOD_SCHEMAS['work.stop'].params.safeParse({
        ...command,
        ...ref,
        force: true,
      }).success,
    ).toBe(false);
    expect(
      ADMIN2_METHOD_SCHEMAS['admin.work.stop'].params.parse({
        ...command,
        ...ref,
        force: false,
      }).force,
    ).toBe(false);
  });
  it('validates nested settings, refs and errors', () => {
    expect(() =>
      decodeV2('session.start', {
        ...turn,
        settings: { ...settings, mode: 'future' },
      }),
    ).toThrow();
    expect(() =>
      decodeV2('session.start', {
        ...turn,
        settings: { ...settings, controllerId: 'other' },
      }),
    ).toThrow();
    expect(
      WorkSchema.safeParse({ ...work, generation: Number.MAX_SAFE_INTEGER + 1 })
        .success,
    ).toBe(false);
    for (const code of ['HISTORY_TOO_LARGE', 'HISTORY_FAILED']) {
      const error = { code, reason: 'History unavailable' };
      expect(FailureSchema.parse(error)).toEqual(error);
      expect(
        ReceiptSchema.safeParse({ state: 'refused', operationId: 'op', error })
          .success,
      ).toBe(true);
      expect(
        FailureSchema.safeParse({
          ...error,
          capacity: { ...capacity, extra: 1 },
        }).success,
      ).toBe(false);
    }
  });
  it('bounds the hook without fixing a menu of durations', () => {
    for (const hookMs of [1, 12345, 3570000])
      expect(WaitSchema.safeParse({ ...wait, hookMs }).success).toBe(true);
    for (const hookMs of [0, -1, 1.5, 3570001, Infinity])
      expect(WaitSchema.safeParse({ ...wait, hookMs }).success).toBe(false);
  });
});

describe('turn_state activity of a running turn', () => {
  const state = {
    id: 'turn-state-1',
    eventType: 'turn_state',
    timestamp: 1,
    sessionId: 's',
    messageId: 'm',
    phase: 'generating',
    revision: 2,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: null,
  };
  const task = {
    taskId: 'tool-1',
    taskType: 'shell',
    description: 'npm test',
    status: 'running',
  };

  it('accepts a state without and with the activity fields', () => {
    expect(HistoryEventSchema.safeParse(state).success).toBe(true);
    expect(
      HistoryEventSchema.safeParse({
        ...state,
        backgroundWorking: true,
        stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
        generatingTasks: [task],
      }).success,
    ).toBe(true);
  });

  it.each([
    { stallNotice: { reason: 'inactive', silentMs: 1, extra: true } },
    { generatingTasks: [{ ...task, extra: true }] },
  ])('rejects unknown keys %j', (bad) => {
    expect(HistoryEventSchema.safeParse({ ...state, ...bad }).success).toBe(
      false,
    );
  });
});

describe('B4a optional steer boundary payload', () => {
  const boundary = {
    id: 'steer:1',
    eventType: 'message_start',
    timestamp: 1,
    sessionId: 's',
    messageId: 'client-1',
    clientMessageId: 'client-1',
    role: 'user',
    promptBoundary: 'steered',
  };
  it('accepts old peers and retains empty text, images and attachment names', () => {
    expect(HistoryEventSchema.safeParse(boundary).success).toBe(true);
    const payload = {
      ...boundary,
      steeredText: '',
      imageCount: 1,
      attachmentNames: ['diagram.png'],
    };
    expect(HistoryEventSchema.parse(payload)).toEqual(payload);
  });
  it.each([{ steeredText: 1 }, { attachmentNames: [1] }])(
    'rejects malformed payload %j',
    (payload) => {
      expect(
        HistoryEventSchema.safeParse({ ...boundary, ...payload }).success,
      ).toBe(false);
    },
  );
});
