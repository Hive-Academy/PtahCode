import { TestBed } from '@angular/core/testing';
import { COMMAND_CENTER_ORIGIN_STAMP } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  CommandCenterOriginStampAdapter,
  provideCommandCenterOriginStamp,
} from './command-center-origin-stamp.provider';

describe('CommandCenterOriginStampAdapter', () => {
  const success = { success: true, data: { ok: true } };
  const notFound = {
    success: true,
    data: { ok: false, reason: 'session-not-found' },
  };
  const workspace = '/workspace';
  const sessionId = '11111111-1111-4111-8111-111111111111';
  let call: jest.Mock;
  let adapter: CommandCenterOriginStampAdapter;

  beforeEach(() => {
    call = jest.fn().mockResolvedValue(success);
    TestBed.configureTestingModule({
      providers: [
        ...provideCommandCenterOriginStamp(),
        { provide: ClaudeRpcService, useValue: { call } },
      ],
    });
    adapter = TestBed.inject(CommandCenterOriginStampAdapter);
  });

  it('shares memoized successes between the token and awaitable path by workspace and session', async () => {
    const token = TestBed.inject(COMMAND_CENTER_ORIGIN_STAMP);
    expect(token).toBe(adapter);
    token.stamp(workspace, sessionId);
    await adapter.stampAndWait(workspace, sessionId);
    await adapter.stampAndWait(workspace, sessionId);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      'session:setOrganization',
      { sessionId, origin: 'command-center' },
      { timeout: 5000 },
    );
    await adapter.stampAndWait('/another', sessionId);
    await adapter.stampAndWait(workspace, 'another-session');
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('leaves not-found, unavailable, and RPC errors retryable', async () => {
    call
      .mockResolvedValueOnce(notFound)
      .mockResolvedValueOnce({
        success: true,
        data: { ok: false, reason: 'organization-unavailable' },
      })
      .mockResolvedValueOnce({ success: false, errorCode: 'INVALID_PARAMS' })
      .mockRejectedValueOnce(new Error('transport'));
    for (let i = 0; i < 6; i++) {
      await adapter.stampAndWait(workspace, sessionId);
    }
    expect(call).toHaveBeenCalledTimes(5);
  });

  it('coalesces pending triggers into one follow-up on retryable failure', async () => {
    let finish!: (result: typeof notFound) => void;
    call.mockReturnValueOnce(
      new Promise<typeof notFound>((resolve) => {
        finish = resolve;
      }),
    );
    const first = adapter.stampAndWait(workspace, sessionId);
    await Promise.resolve();
    expect(call).toHaveBeenCalledTimes(1);
    expect(adapter.stampAndWait(workspace, sessionId)).toBe(first);
    adapter.stamp(workspace, sessionId);
    expect(call).toHaveBeenCalledTimes(1);
    finish(notFound);
    await first;
    expect(call).toHaveBeenCalledTimes(2);
    await adapter.stampAndWait(workspace, sessionId);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('memoizes exactly the backend root-eligibility refusal', async () => {
    call.mockResolvedValueOnce({
      success: false,
      errorCode: 'INVALID_PARAMS',
      error: 'command-center origin requires a root session',
    });
    await adapter.stampAndWait(workspace, sessionId);
    await adapter.stampAndWait(workspace, sessionId);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
