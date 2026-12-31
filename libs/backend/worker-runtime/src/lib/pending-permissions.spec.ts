import {
  PendingPermissionIndex,
  PermissionAnswerError,
  REMOTE_PERMISSION_TIMEOUT_MS,
  remotePermissionDeadline,
  withRemotePermissionDeadline,
  assertManualApproval,
} from './pending-permissions';
import type {
  ISdkPermissionHandler,
  PermissionRequest,
} from '@ptah-extension/shared';
import { SessionLogWriter } from './session-log-writer';

it('refuses worker auto-approve flags and environment', () => {
  expect(() => assertManualApproval(['--auto-approve'], undefined)).toThrow();
  expect(() => assertManualApproval([], 'true')).toThrow();
  expect(() => assertManualApproval([], undefined)).not.toThrow();
});

it('first answer wins synchronously; auto-approve is refused', async () => {
  const handleResponse = jest.fn().mockReturnValue(true);
  const handler = { handleResponse } as unknown as ISdkPermissionHandler;
  const index = new PendingPermissionIndex(handler);
  const writer = {
    enqueue: jest.fn().mockResolvedValue({}),
  } as unknown as SessionLogWriter;
  index.add({ id: 'r1', sessionId: 's1' } as PermissionRequest);
  const response = { id: 'r1', decision: 'allow' as const };
  const first = index.answer('s1', response, 'Client', writer);
  await expect(
    index.answer('s1', response, 'Client', writer),
  ).rejects.toBeInstanceOf(PermissionAnswerError);
  await first;
  expect(handleResponse).toHaveBeenCalledTimes(1);
  expect(writer.enqueue).toHaveBeenCalledWith('worker:permission.answered', {
    requestId: 'r1',
    decision: 'allow',
    by: 'Client',
  });
  index.add({ id: 'r2', sessionId: 's1' } as PermissionRequest);
  await expect(
    index.answer(
      's1',
      { id: 'r2', decision: 'always_allow' },
      'Client',
      writer,
    ),
  ).rejects.toBeInstanceOf(PermissionAnswerError);
  expect(handleResponse).toHaveBeenCalledTimes(1);
});

describe('remote permission expiry', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
  });
  afterEach(() => jest.useRealTimers());

  const raise = (id: string, sessionId = 's1', timestamp = Date.now()) =>
    ({ id, sessionId, timestamp, timeoutAt: 0 }) as PermissionRequest;
  function fixture() {
    const cancelRequest = jest.fn().mockReturnValue(true);
    const handleResponse = jest.fn().mockReturnValue(true);
    const writer = {
      enqueue: jest.fn().mockResolvedValue({}),
    } as unknown as SessionLogWriter;
    const onExpired = jest.fn();
    const index = new PendingPermissionIndex(
      { handleResponse, cancelRequest } as unknown as ISdkPermissionHandler,
      { findWriter: () => writer, onExpired },
    );
    return { handleResponse, cancelRequest, writer, onExpired, index };
  }

  it('denies after 60 s, writes the answered record and refuses a late answer', async () => {
    const f = fixture();
    f.index.add(raise('r1'));
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS - 1);
    expect(f.cancelRequest).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(f.cancelRequest).toHaveBeenCalledWith(
      'r1',
      'host-timeout',
      'No answer from the controller within 60 s',
    );
    expect(f.writer.enqueue).toHaveBeenCalledWith(
      'worker:permission.answered',
      { requestId: 'r1', decision: 'deny', by: 'Worker timeout' },
    );
    expect(f.handleResponse).not.toHaveBeenCalled();
    expect(f.onExpired).toHaveBeenCalledWith('r1', 's1');
    await expect(
      f.index.answer('s1', { id: 'r1', decision: 'allow' }, 'C', f.writer),
    ).rejects.toBeInstanceOf(PermissionAnswerError);
    expect(f.cancelRequest).toHaveBeenCalledTimes(1);
  });

  it('counts from the request timestamp, not from when it was indexed', () => {
    const f = fixture();
    f.index.add(raise('r1', 's1', Date.now() - 50_000));
    jest.advanceTimersByTime(10_000);
    expect(f.cancelRequest).toHaveBeenCalledTimes(1);
  });

  it('stops the timer on answer, auto-resolve, session end and dispose', async () => {
    const f = fixture();
    for (const id of ['a', 'b', 'c', 'd']) f.index.add(raise(id));
    f.index.add(raise('other', 's2'));
    await f.index.answer('s1', { id: 'a', decision: 'allow' }, 'C', f.writer);
    f.index.remove('b');
    f.index.clearSession('s1');
    f.index.dispose();
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS);
    expect(f.handleResponse).toHaveBeenCalledTimes(1);
    expect(f.handleResponse).toHaveBeenCalledWith('a', {
      id: 'a',
      decision: 'allow',
    });
    expect(f.cancelRequest).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps a refused answer pending: it can be answered again and its deadline still runs', async () => {
    const f = fixture();
    f.index.add(raise('r1'));
    f.index.add(raise('r2'));
    const refusal = new Error('An agent controls the desktop.');
    f.handleResponse.mockImplementation(() => {
      throw refusal;
    });
    for (const id of ['r1', 'r2']) {
      await expect(
        f.index.answer('s1', { id, decision: 'allow' }, 'C', f.writer),
      ).rejects.toBe(refusal);
    }
    expect(f.writer.enqueue).not.toHaveBeenCalled();

    f.handleResponse.mockReturnValue(true);
    await f.index.answer('s1', { id: 'r1', decision: 'deny' }, 'C', f.writer);
    expect(f.writer.enqueue).toHaveBeenCalledWith(
      'worker:permission.answered',
      { requestId: 'r1', decision: 'deny', by: 'C' },
    );
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS);
    expect(f.cancelRequest).toHaveBeenCalledTimes(1);
    expect(f.cancelRequest).toHaveBeenCalledWith(
      'r2',
      'host-timeout',
      'No answer from the controller within 60 s',
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('re-adding a request replaces its timer', () => {
    const f = fixture();
    f.index.add(raise('r1'));
    f.index.add(raise('r1'));
    expect(jest.getTimerCount()).toBe(1);
  });

  const heldRequest = (id: string) =>
    ({ id, tabId: 'tab-1', timestamp: 0, timeoutAt: 0 }) as PermissionRequest;

  it('denies a held request 60 s after capture when its session never resolves', () => {
    const f = fixture();
    f.index.hold(heldRequest('h1'), 'tab-1');
    expect(f.index.heldCount('tab-1')).toBe(1);
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS - 1);
    expect(f.cancelRequest).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(f.cancelRequest).toHaveBeenCalledWith(
      'h1',
      'host-timeout',
      'No answer from the controller within 60 s',
    );
    // No session: nothing to route and no log to write.
    expect(f.onExpired).not.toHaveBeenCalled();
    expect(f.writer.enqueue).not.toHaveBeenCalled();
    expect(f.index.heldCount('tab-1')).toBe(0);
  });

  it('binds a held request to its session without restarting the clock', async () => {
    const f = fixture();
    f.index.hold(heldRequest('h1'), 'tab-1');
    jest.advanceTimersByTime(40_000);
    expect(f.index.bindTab('tab-1', 's1')).toEqual(['h1']);
    expect(f.index.heldCount('tab-1')).toBe(0);
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS - 40_000 - 1);
    expect(f.cancelRequest).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(f.cancelRequest).toHaveBeenCalledTimes(1);
    expect(f.onExpired).toHaveBeenCalledWith('h1', 's1');
    expect(f.writer.enqueue).toHaveBeenCalledWith(
      'worker:permission.answered',
      { requestId: 'h1', decision: 'deny', by: 'Worker timeout' },
    );
  });

  it('a bound held request can be answered; auto-resolve, denyHeld and dispose stop held timers', async () => {
    const f = fixture();
    f.index.hold(heldRequest('h1'), 'tab-1');
    f.index.bindTab('tab-1', 's1');
    await f.index.answer('s1', { id: 'h1', decision: 'allow' }, 'C', f.writer);
    f.index.hold(heldRequest('h2'), 'tab-2');
    f.index.remove('h2');
    f.index.hold(heldRequest('h3'), 'tab-3');
    f.index.denyHeld('tab-3');
    expect(f.cancelRequest).toHaveBeenCalledWith(
      'h3',
      'host-teardown',
      'Session start ended without a session',
    );
    f.index.hold(heldRequest('h4'), 'tab-4');
    f.index.dispose();
    jest.advanceTimersByTime(REMOTE_PERMISSION_TIMEOUT_MS);
    expect(f.handleResponse).toHaveBeenCalledTimes(1);
    expect(f.cancelRequest).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('computes the forwarded deadline', () => {
    expect(remotePermissionDeadline({ timestamp: 5, timeoutAt: 0 })).toBe(
      5 + REMOTE_PERMISSION_TIMEOUT_MS,
    );
    // An earlier engine deadline wins.
    expect(remotePermissionDeadline({ timestamp: 5, timeoutAt: 100 })).toBe(
      100,
    );
    expect(remotePermissionDeadline({ timestamp: 0, timeoutAt: 0 }, 7)).toBe(
      7 + REMOTE_PERMISSION_TIMEOUT_MS,
    );
    expect(
      withRemotePermissionDeadline({ id: 'r', timestamp: 5, timeoutAt: 0 }),
    ).toEqual({
      id: 'r',
      timestamp: 5,
      timeoutAt: 5 + REMOTE_PERMISSION_TIMEOUT_MS,
    });
    expect(withRemotePermissionDeadline({ id: 'r' })).toEqual({ id: 'r' });
    expect(withRemotePermissionDeadline(null)).toBeNull();
  });
});

it('rejects a worker answer after the SDK permission has expired', async () => {
  const handler: ISdkPermissionHandler = {
    getPendingCliAgentPermissions: () => [],
    handleResponse: jest.fn().mockReturnValue(false),
    cancelRequest: jest.fn().mockReturnValue(false),
    handleQuestionResponse: jest.fn(),
    getPermissionLevel: () => 'ask',
    cleanupPendingPermissions: jest.fn(),
  };
  const index = new PendingPermissionIndex(handler);
  const writer = { enqueue: jest.fn().mockResolvedValue({}) };
  index.add({ id: 'expired', sessionId: 's1' } as PermissionRequest);
  await expect(
    index.answer('s1', { id: 'expired', decision: 'allow' }, 'Client', writer),
  ).rejects.toBeInstanceOf(PermissionAnswerError);
  expect(writer.enqueue).not.toHaveBeenCalled();
});
