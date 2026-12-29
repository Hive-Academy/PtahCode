import { RemoteClient } from './remote-client';
import { WS_LIMITS } from '../remote-access.constants';
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (t: NodeJS.Timeout) => clearInterval(t),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
};
function socket() {
  return {
    send: jest.fn(),
    ping: jest.fn(),
    close: jest.fn(),
    terminate: jest.fn(),
    bufferedAmount: 0,
    readyState: 1 as const,
  };
}
it('checks the prior backlog and drops pending replies immediately on close', () => {
  jest.useFakeTimers();
  try {
    const ws = socket();
    const log = { event: jest.fn() };
    const client = new RemoteClient(ws, clock, log, jest.fn());
    client.authenticate({
      deviceId: 'a',
      absoluteExpiresAt: Infinity,
      lastSeenAt: Date.now(),
    });
    const pending = client.beginCall('secret');
    client.send({ type: 'rpc:response', data: 'a'.repeat(20 * 1024 * 1024) });
    expect(log.event).toHaveBeenCalledWith('outbound-size-warning', {
      type: 'rpc:response',
    });
    ws.bufferedAmount = WS_LIMITS.backlogCloseBytes;
    expect(client.sendText('allowed')).toBe(true);
    ws.bufferedAmount++;
    expect(client.sendText('dropped')).toBe(false);
    expect(ws.close).toHaveBeenCalledWith(4408, 'slow-client');
    expect(client.finishCall(pending)).toBeUndefined();
    expect(ws.send).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(2000);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
it('rate-limits wake pings to one per second per client', () => {
  jest.useFakeTimers({ now: 1000 });
  try {
    const client = new RemoteClient(
      socket(),
      clock,
      { event: jest.fn() },
      jest.fn(),
    );
    expect(client.allowWakePing()).toBe(true);
    expect(client.allowWakePing()).toBe(false);
    jest.advanceTimersByTime(999);
    expect(client.allowWakePing()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(client.allowWakePing()).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
