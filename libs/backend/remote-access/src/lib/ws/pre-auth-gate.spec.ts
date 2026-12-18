import { Socket } from 'node:net';
import { once } from 'node:events';
import { PreAuthGate } from './pre-auth-gate';

it('counts head and following chunks exactly once and latches overflow', () => {
  const raw = new Socket();
  const overflow = jest.fn();
  const gate = new PreAuthGate(raw, overflow);
  gate.feed(Buffer.alloc(2000));
  raw.emit('data', Buffer.alloc(2096));
  expect(gate.read(4096)?.length).toBe(4096);
  raw.emit('data', Buffer.alloc(1));
  gate.feed(Buffer.alloc(10));
  expect(gate.read()).toBeNull();
  expect(overflow).toHaveBeenCalledTimes(1);
  expect(gate.overflowed).toBe(true);
  gate.destroy();
  expect(raw.destroyed).toBe(true);
});
it('withholds an entire oversized head', () => {
  const gate = new PreAuthGate(new Socket(), jest.fn());
  gate.feed(Buffer.alloc(4097));
  expect(gate.read()).toBeNull();
  expect(gate.overflowed).toBe(true);
  gate.destroy();
});
it('passes through after auth and closes with the raw stream', async () => {
  const raw = new Socket();
  const gate = new PreAuthGate(raw, jest.fn());
  gate.feed(Buffer.alloc(4096));
  gate.unlimited();
  raw.emit('data', Buffer.alloc(4097));
  expect(gate.read(8193)?.length).toBe(8193);
  const closed = once(gate, 'close');
  raw.destroy();
  await closed;
});
