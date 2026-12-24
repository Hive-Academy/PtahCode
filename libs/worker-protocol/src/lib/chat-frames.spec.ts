import {
  ClientInbound,
  HistoryLimits,
  HistoryErrorSchema,
  HistoryPageSchema,
  HistoryPagesSchema,
  WireAttachSchema,
  Push2Schema,
  Record2Schema,
  EventFrame2Schema,
  parseProfile2Frame,
  parseHistoryPages,
  reply2Schema,
} from './chat-frames';
const watermark = { epoch: 'e', afterSeq: 0 };
const header = {
  requestId: 'r',
  snapshotId: 'snap',
  workspaceId: 'ws',
  sessionId: 's',
  watermark,
  pages: 1,
  eventCount: 1,
  source: 'snapshot',
  live: false,
};
const event = {
  eventType: 'text_delta',
  id: 'a',
  timestamp: 1,
  messageId: 'm',
  delta: 'é',
  blockIndex: 0,
};
const page = { ...header, v: 1, kind: 'history', index: 0, events: [event] };
const wire = {
  mode: 'snapshot',
  events: [],
  live: false,
  lock: { state: 'free' },
  liveState: null,
  work: [],
  outcomes: [],
  watermark: 0,
  next: null,
  history: header,
};
describe('profile 2 frames', () => {
  it('validates snapshot attach and empty histories', () => {
    expect(WireAttachSchema.parse(wire)).toEqual(wire);
    expect(
      WireAttachSchema.safeParse({ ...wire, events: [event] }).success,
    ).toBe(false);
    expect(
      HistoryPageSchema.safeParse({ ...page, events: [], eventCount: 0 })
        .success,
    ).toBe(true);
    for (const patch of [
      { index: 1 },
      { pages: 257 },
      { events: [] },
      { extra: 1 },
      { events: [{ ...event, delta: false }] },
      { events: [{ ...event, extra: 1 }] },
      { events: [{ ...event, sessionId: 'other' }] },
    ])
      expect(HistoryPageSchema.safeParse({ ...page, ...patch }).success).toBe(
        false,
      );
  });
  it('requires contiguous, identical heads and exact totals', () => {
    const first = { ...page, pages: 2, eventCount: 2 };
    const last = { ...first, index: 1 };
    expect(HistoryPagesSchema.safeParse([first, last]).success).toBe(true);
    for (const other of [
      first,
      { ...last, eventCount: 3 },
      { ...last, snapshotId: 'new' },
      { ...last, watermark: { ...watermark, epoch: 'new' } },
    ])
      expect(HistoryPagesSchema.safeParse([first, other]).success).toBe(false);
    const pages = Array.from({ length: 256 }, (_, index) => ({
      ...page,
      pages: 256,
      eventCount: 256,
      index,
    }));
    expect(HistoryPagesSchema.safeParse(pages).success).toBe(true);
  });
  it('counts complete UTF-8 frames and refuses a single oversized event', () => {
    const remaining =
      HistoryLimits.frameBytes - Buffer.byteLength(JSON.stringify(page));
    const full = {
      ...page,
      events: [{ ...event, delta: event.delta + 'a'.repeat(remaining) }],
    };
    expect(HistoryPageSchema.safeParse(full).success).toBe(true);
    expect(
      HistoryPageSchema.safeParse({
        ...full,
        events: [{ ...full.events[0], delta: full.events[0].delta + 'a' }],
      }).success,
    ).toBe(false);
    expect(() =>
      parseProfile2Frame(2, HistoryPageSchema, ' ' + JSON.stringify(full)),
    ).toThrow();
    expect(ClientInbound.authenticatedV1HistoryBytes).toBe(8388608);
    expect(HistoryLimits).toMatchObject({
      pages: 256,
      timeoutMs: 30000,
      activePerSocket: 2,
      totalBytes: 16777216,
    });
  });
  it('bounds aggregate bytes independently of page count', () => {
    const pages = Array.from({ length: 17 }, (_, index) => ({
      ...page,
      index,
      pages: 17,
      eventCount: 17,
      events: [{ ...event, delta: '' }],
    }));
    const size = (p: typeof page) => Buffer.byteLength(JSON.stringify(p));
    const fixed = pages.reduce((sum, p) => sum + size(p), 0);
    const available = HistoryLimits.totalBytes - fixed;
    pages.forEach((p, index) => {
      p.events[0].delta = 'x'.repeat(
        Math.floor(available / pages.length) +
          (index < available % pages.length ? 1 : 0),
      );
    });
    expect(HistoryPagesSchema.safeParse(pages).success).toBe(true);
    const raw = pages.map((p) => JSON.stringify(p));
    raw[0] += ' ';
    expect(() => parseHistoryPages(2, raw)).toThrow(
      'History exceeds byte limit',
    );
    pages[0].events[0].delta += '!';
    expect(HistoryPagesSchema.safeParse(pages).success).toBe(false);
  });
  it('substitutes a scoped history error for a failed baseline', () => {
    const failure = {
      v: 1,
      kind: 'history-error',
      requestId: 'r',
      sessionId: 's',
      watermark: { epoch: 'e', afterSeq: 3 },
      code: 'TOO_LARGE',
    };
    for (const code of ['TOO_LARGE', 'FAILED'])
      expect(HistoryErrorSchema.safeParse({ ...failure, code }).success).toBe(
        true,
      );
    for (const patch of [
      { code: 'HISTORY_FAILED' },
      { extra: 1 },
      { watermark: { ...watermark, extra: 1 } },
    ])
      expect(
        HistoryErrorSchema.safeParse({ ...failure, ...patch }).success,
      ).toBe(false);
    expect(() =>
      parseProfile2Frame(1, HistoryErrorSchema, JSON.stringify(failure)),
    ).toThrow();
    expect(
      parseProfile2Frame(2, HistoryErrorSchema, JSON.stringify(failure)),
    ).toEqual(failure);
    const baseline = {
      ...page,
      source: 'baseline',
      seq: 3,
      ts: 1,
      historyMark: { count: 1, lastEventId: 'a' },
      watermark: failure.watermark,
    };
    const { live, ...valid } = baseline;
    expect(live).toBe(false);
    expect(HistoryPageSchema.safeParse(valid).success).toBe(true);
    expect(HistoryPageSchema.safeParse({ ...valid, seq: 4 }).success).toBe(
      false,
    );
  });
  it('correlates push and record discriminants with strict payloads', () => {
    const push = {
      v: 1,
      kind: 'ctl',
      type: 'capacity.changed',
      payload: { used: 0, limit: 1, revision: 1 },
    };
    expect(Push2Schema.parse(push)).toEqual(push);
    expect(
      Push2Schema.safeParse({
        ...push,
        payload: { ...push.payload, controllerId: 'peer' },
      }).success,
    ).toBe(false);
    const record = {
      type: 'worker:planning.changed',
      payload: {
        generation: 1,
        revision: 0,
        planning: true,
        changedBy: null,
        confirmed: {
          model: 'm',
          mode: 'ask',
          effort: null,
          catalogRevision: 0,
        },
      },
    };
    expect(Record2Schema.parse(record)).toEqual(record);
    const evt = {
      ...record,
      v: 1,
      kind: 'evt',
      sessionId: 's',
      seq: 1,
      epoch: 'e',
      ts: 1,
    };
    expect(EventFrame2Schema.safeParse(evt).success).toBe(true);
    expect(
      EventFrame2Schema.safeParse({ ...evt, type: 'worker:question.request' })
        .success,
    ).toBe(false);
    const reply = {
      v: 1,
      kind: 'res',
      id: 'r',
      ok: false,
      meta: { now: 0 },
      error: { code: 'HISTORY_FAILED', reason: 'Unavailable' },
    };
    expect(reply2Schema('session.attach').parse(reply)).toEqual(reply);
    expect(
      reply2Schema('session.attach').safeParse({
        ...reply,
        meta: { now: 0, extra: true },
      }).success,
    ).toBe(false);
  });
});
