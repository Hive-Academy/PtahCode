import 'reflect-metadata';

import type { SessionIdResolvedPayload } from './session-id-resolved-callback-registry';
import { NextTurnReminderQueue } from './next-turn-reminder.queue';

function setup() {
  const callbacks = new Set<(event: SessionIdResolvedPayload) => void>();
  const queue = new NextTurnReminderQueue({
    register(callback) {
      callbacks.add(callback);
      return () => {
        callbacks.delete(callback);
      };
    },
  });
  const resolve = (
    tabId: string | undefined,
    realSessionId: string,
    previousSessionId?: string,
  ) => {
    for (const callback of callbacks) {
      callback({
        tabId,
        realSessionId,
        previousSessionId,
        timestamp: Date.now(),
      });
    }
  };
  return { queue, resolve, callbacks };
}

describe('NextTurnReminderQueue', () => {
  it('reports a waiting entry under the tab key and the resolved id', () => {
    const { queue, resolve } = setup();
    expect(queue.has('tab')).toBe(false);
    queue.put('tab', 'text');
    resolve('tab', 'real');
    expect([queue.has('tab'), queue.has('real')]).toEqual([true, true]);
    queue.take('real');
    expect(queue.has('tab')).toBe(false);
  });

  it('reports the exact removed tickets on overwrite, eviction, discard and disposal', () => {
    const { queue } = setup();
    const removed = jest.fn();
    queue.onRemoved('gate', () => {
      throw new Error('listener failed');
    });
    queue.onRemoved('gate', removed);

    const overwritten = queue.put('one', 'original', 'gate');
    const evicted = queue.put('one', 'replacement', 'gate');
    for (let index = 0; index < 200; index++)
      queue.put(`other-${index}`, 'other');
    const discarded = queue.put('two', 'discarded', 'gate');
    if (discarded === null)
      throw new Error('Expected an assigned queue ticket');
    queue.discardTicket(discarded);
    const disposed = queue.put('three', 'disposed', 'gate');
    queue.dispose();

    expect(removed.mock.calls.flat()).toEqual([
      { ticket: overwritten, key: 'one', reason: 'overwritten' },
      { ticket: evicted, key: 'one', reason: 'evicted' },
      { ticket: discarded, key: 'two', reason: 'discarded' },
      { ticket: disposed, key: 'three', reason: 'disposed' },
    ]);
  });

  it.each([true, false])(
    'keeps the gate entry regardless of enqueue order (gate first: %s)',
    (gateFirst) => {
      const { queue } = setup();
      const gate = () => queue.put('tab', 'gate', 'host-routing-gate');
      const preflight = () =>
        queue.put('tab', 'preflight', 'host-routing', undefined, {
          yieldTo: ['host-routing-gate'],
        });
      if (gateFirst) {
        gate();
        expect(preflight()).toBeNull();
      } else {
        preflight();
        gate();
      }
      expect(queue.take('tab')).toBe('gate');
      expect(queue.take('tab')).toBeNull();
    },
  );

  it.each([true, false])(
    'preserves the gate ticket across rekey (gate on tab: %s)',
    (gateOnTab) => {
      const { queue, resolve } = setup();
      const gate = jest.fn();
      const preflight = jest.fn();
      queue.onRemoved('host-routing-gate', gate);
      queue.onRemoved('host-routing', preflight);
      const ticket = queue.put(
        gateOnTab ? 'tab' : 'sdk',
        'gate',
        'host-routing-gate',
      );
      const droppedKey = gateOnTab ? 'sdk' : 'tab';
      const dropped = queue.put(
        droppedKey,
        'preflight',
        'host-routing',
        undefined,
        {
          yieldTo: ['host-routing-gate'],
        },
      );
      resolve('tab', 'sdk');
      expect(preflight.mock.calls).toEqual([
        [{ ticket: dropped, key: droppedKey, reason: 'rekey-dropped' }],
      ]);
      expect(gate).not.toHaveBeenCalled();
      expect(queue.take('tab')).toBe('gate');
      expect(gate.mock.calls).toEqual([
        [{ ticket, key: 'sdk', reason: 'drained' }],
      ]);
    },
  );

  it('replaces a pending reminder, caps text, and drains once', () => {
    const { queue } = setup();
    queue.put('tab', 'stale');
    queue.put('tab', 'x'.repeat(601));
    expect(queue.take('tab')).toBe('x'.repeat(600));
    expect(queue.take('tab')).toBeNull();
  });

  it('bounds pending entries at 200 and evicts the oldest', () => {
    const { queue } = setup();
    for (let i = 0; i < 201; i++) queue.put(`tab-${i}`, `text-${i}`);
    expect(queue.take('tab-0')).toBeNull();
    expect(queue.take('tab-200')).toBe('text-200');
  });

  it('moves a pre-resolution reminder and routes later tab puts to the SDK id', () => {
    const { queue, resolve } = setup();
    queue.put('tab', 'before');
    resolve('tab', 'sdk');
    expect(queue.take('sdk')).toBe('before');
    queue.put('tab', 'after');
    expect(queue.take('sdk')).toBe('after');
  });

  it('keeps a Claude reminder separate when a Codex tab resolves', () => {
    const { queue, resolve } = setup();
    queue.put('claude-tab', 'claude');
    queue.put('codex-tab', 'codex');
    resolve('codex-tab', 'codex-thread');
    expect(queue.take('codex-thread')).toBe('codex');
    expect(queue.take('claude-tab')).toBe('claude');
  });

  it('routes a put after resolution and keeps the newer entry on collision', () => {
    const { queue, resolve } = setup();
    resolve('tab', 'sdk');
    queue.put('tab', 'after');
    expect(queue.take('sdk')).toBe('after');

    queue.put('tab-2', 'older');
    queue.put('sdk-2', 'newer');
    resolve('tab-2', 'sdk-2');
    expect(queue.take('sdk-2')).toBe('newer');
  });

  it('rekeys a rotated session and flattens aliases', () => {
    const { queue, resolve } = setup();
    resolve('tab', 'old');
    queue.put('tab', 'pending');
    resolve('tab', 'new', 'old');
    expect(queue.take('new')).toBe('pending');
    queue.put('old', 'again');
    expect(queue.take('new')).toBe('again');
  });

  it('discard by tab clears a rekeyed reminder; missing keys are no-ops', () => {
    const { queue, resolve } = setup();
    queue.discard('absent', 'routing');
    queue.put('tab', 'pending', 'routing');
    resolve('tab', 'sdk');
    queue.discard('tab', 'routing');
    expect(queue.take('sdk')).toBeNull();
    queue.put('tab', 'next', 'routing');
    queue.discard('sdk', 'routing');
    expect(queue.take('sdk')).toBeNull();
  });

  it("a keyed discard keeps another producer's entry at the same session key", () => {
    const { queue, resolve } = setup();
    queue.put('tab', 'routing', 'routing');
    resolve('tab', 'sdk');
    // Another producer replaces routing's entry at the same resolved key.
    queue.put('sdk', 'other producer', 'other');
    queue.discard('tab', 'routing');
    queue.discard('sdk', 'routing');
    expect(queue.take('sdk')).toBe('other producer');
    queue.put('sdk', 'untagged');
    queue.discard('sdk', 'routing');
    expect(queue.take('sdk')).toBe('untagged');
  });

  it("withholds a gated owner's entries while its gate reads false, until released", () => {
    const { queue } = setup();
    const enabled = { on: false };
    const release = queue.gateOwner('routing', () => enabled.on);
    queue.put('a', 'routing a', 'routing');
    queue.put('b', 'other b', 'other');
    expect(queue.allows('routing')).toBe(false);
    expect(queue.allows(null)).toBe(true);
    expect(queue.takeEntry('a')).toBeNull();
    // Withheld entries are drained, not kept for later.
    enabled.on = true;
    expect(queue.take('a')).toBeNull();
    expect(queue.takeEntry('b')).toEqual({ text: 'other b', owner: 'other' });
    enabled.on = false;
    release();
    queue.put('a', 'routing again', 'routing');
    expect(queue.take('a')).toBe('routing again');
  });

  it('bounds aliases and releases its one registry subscription on dispose', () => {
    const { queue, resolve, callbacks } = setup();
    expect(callbacks.size).toBe(1);
    for (let i = 0; i < 201; i++) resolve(`tab-${i}`, `sdk-${i}`);
    queue.put('tab-0', 'evicted alias');
    expect(queue.take('sdk-0')).toBeNull();
    queue.put('tab-200', 'retained alias');
    expect(queue.take('sdk-200')).toBe('retained alias');
    queue.dispose();
    expect(callbacks.size).toBe(0);
  });

  it('discards only the entries of one owner, across tab and resolved keys', () => {
    const { queue, resolve } = setup();
    queue.put('tab-a', 'routing a', 'routing');
    resolve('tab-a', 'sdk-a');
    queue.put('tab-b', 'routing b', 'routing');
    queue.put('tab-c', 'other producer', 'other');
    queue.put('tab-d', 'untagged');
    queue.discardOwned('routing');
    expect(queue.take('sdk-a')).toBeNull();
    expect(queue.take('tab-b')).toBeNull();
    expect(queue.take('tab-c')).toBe('other producer');
    expect(queue.take('tab-d')).toBe('untagged');
  });
});
