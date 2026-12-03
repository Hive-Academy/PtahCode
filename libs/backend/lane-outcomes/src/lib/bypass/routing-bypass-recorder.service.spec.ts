import type { RoutingBypassEvent } from '@ptah-extension/shared';
import { RoutingBypassRecorder } from './routing-bypass-recorder.service';
import { RoutingBypassReader } from './routing-bypass-reader.service';

const event: RoutingBypassEvent = {
  eventId: 'first', kind: 'routed', sessionId: 'session', workspaceRoot: '/workspace', occurredAt: 10,
};

function fixture() {
  const insertIfAbsent = jest.fn(async (_event: RoutingBypassEvent) => undefined);
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const recorder = new RoutingBypassRecorder({ insertIfAbsent }, logger, 1);
  return { recorder, insertIfAbsent, logger };
}

it('validates writes and defers store calls to a later turn', async () => {
  const { recorder, insertIfAbsent, logger } = fixture();
  recorder.record({ ...event, occurredAt: -1 });
  expect(logger.warn).toHaveBeenCalledWith('Invalid routing bypass event', { errorName: 'ZodError' });
  expect(recorder.status()).toEqual({ degraded: true, droppedCount: 1 });
  expect(recorder.record(event)).toBeUndefined();
  expect(insertIfAbsent).not.toHaveBeenCalled();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(insertIfAbsent.mock.calls).toEqual([[event]]);
});

it('reports lifetime degradation through the reader on saturation and drains every admitted event', async () => {
  const { recorder, insertIfAbsent } = fixture();
  const aggregate = jest.fn(async () => ({
    totals: {
      routedSpawns: insertIfAbsent.mock.calls.length, pinnedWithoutRoute: 0, enforceRefusals: 0,
      unroutedSubagentRuns: 0, pinnedByPolicy: { off: 0, advise: 0, enforce: 0 },
      pinnedByPinReason: { withPinReason: 0, withoutPinReason: 0 },
    },
    sessions: [],
  }));
  const reader = new RoutingBypassReader({ aggregate }, recorder, { getWorkspaceRoot: () => '/Workspace/' });
  recorder.record(event);
  recorder.record({ ...event, eventId: 'second' });
  expect(insertIfAbsent).not.toHaveBeenCalled();
  expect(await reader.readBypass({ sinceMs: 10 })).toMatchObject({ degraded: true, droppedCount: 0 });
  expect(aggregate).toHaveBeenCalledWith({ sinceMs: 10, workspaceRoot: '/workspace' });
  await recorder.drain();
  expect(insertIfAbsent.mock.calls.map(([value]) => value.eventId)).toEqual(['first', 'second']);
  expect(await reader.readBypass({ sinceMs: 10 })).toMatchObject({
    degraded: true, droppedCount: 0, totals: { routedSpawns: 2 },
  });
});

it('counts failed writes without logging event data and keeps processing', async () => {
  const { recorder, insertIfAbsent, logger } = fixture();
  insertIfAbsent.mockRejectedValueOnce(new Error('private data'));
  recorder.record(event);
  recorder.record({ ...event, eventId: 'next' });
  await recorder.drain();
  expect(recorder.status()).toEqual({ degraded: true, droppedCount: 1 });
  expect(logger.warn).toHaveBeenCalledWith('Routing bypass write failed', { errorName: 'Error', droppedCount: 1 });
  expect(insertIfAbsent).toHaveBeenCalledTimes(2);
});

it('reports unresolved read scope without querying SQLite', async () => {
  const { recorder } = fixture();
  const aggregate = jest.fn();
  const reader = new RoutingBypassReader({ aggregate }, recorder);
  await expect(reader.readBypass({ sinceMs: 0 })).rejects.toMatchObject({ name: 'WorkspaceUnresolved' });
  expect(aggregate).not.toHaveBeenCalled();
});
