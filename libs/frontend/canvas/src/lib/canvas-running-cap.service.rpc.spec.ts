import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  CanvasRunningCapService,
  SETTING_READ_DEADLINE_MS,
} from './canvas-running-cap.service';

/**
 * The service with the real ClaudeRpcService: an aborted read must release
 * the pending RPC call and its timer, with no error log and no state change.
 */
describe('CanvasRunningCapService with the real ClaudeRpcService', () => {
  let postMessage: jest.Mock;
  let consoleError: jest.SpyInstance;

  const rpc = () => TestBed.inject(ClaudeRpcService);
  /** Reads a private map of the RPC service: the only way to see an unreleased call. */
  const pendingCalls = (client: ClaudeRpcService = rpc()) =>
    (client as unknown as { pendingCalls: Map<string, unknown> }).pendingCalls
      .size;
  const create = () => TestBed.inject(CanvasRunningCapService);
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  /** Answer a posted call by its correlation id. */
  const answer = (callIndex: number, value: unknown) => {
    const { payload } = postMessage.mock.calls[callIndex][0] as {
      payload: { correlationId: string };
    };
    rpc().handleResponse({
      correlationId: payload.correlationId,
      success: true,
      data: { success: true, value },
    } as never);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    postMessage = jest.fn();
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {
      // Silence and count: an abort must log nothing.
    });
    TestBed.configureTestingModule({
      providers: [
        ClaudeRpcService,
        { provide: VSCodeService, useValue: { vscode: { postMessage } } },
      ],
    });
  });

  afterEach(() => {
    consoleError.mockRestore();
    jest.useRealTimers();
  });

  it('releases the pending call and every timer when a newer read replaces a read', async () => {
    const service = create();
    expect(pendingCalls()).toBe(1);
    answer(0, 5);
    await flush();
    expect(pendingCalls()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);

    const older = service.refresh();
    expect(pendingCalls()).toBe(1);
    const newer = service.refresh();
    // The older call is gone at once: only the newest call and its two timers stay.
    expect(pendingCalls()).toBe(1);
    expect(jest.getTimerCount()).toBe(2);
    answer(2, 6);
    await newer;
    await older;
    expect(service.limit()).toBe(6);
    expect(pendingCalls()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('releases the pending call and every timer when the service is destroyed', async () => {
    const service = create();
    // Keep the instance: after the reset, rpc() would build a new, empty one.
    const client = rpc();
    expect(pendingCalls(client)).toBe(1);
    TestBed.resetTestingModule();
    await flush();
    expect(pendingCalls(client)).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(service.limit()).toBe(15);
    expect(consoleError).not.toHaveBeenCalled();
    jest.advanceTimersByTime(60_000);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('aborts the call at the read deadline, before the RPC timeout can log an error', async () => {
    const service = create();
    jest.advanceTimersByTime(SETTING_READ_DEADLINE_MS);
    await flush();
    expect(service.settled()).toBe(true);
    expect(pendingCalls()).toBe(0);
    // Only the retry timer waits now.
    expect(jest.getTimerCount()).toBe(1);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('keeps an answered read unchanged: it sets the limit and leaves nothing pending', async () => {
    const service = create();
    answer(0, 4);
    await flush();
    expect(service.limit()).toBe(4);
    expect(service.settled()).toBe(true);
    expect(pendingCalls()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('does not start a retry or change the limit because of an abort', async () => {
    const service = create();
    answer(0, 7);
    await flush();
    const older = service.refresh();
    const newer = service.refresh();
    answer(2, 9);
    await Promise.all([older, newer]);
    jest.advanceTimersByTime(60_000);
    // Calls: first read, older, newer. The abort of the older call added no retry.
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(service.limit()).toBe(9);
  });
});
