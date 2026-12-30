/**
 * ConnectionCheckRecorder — in-memory last check per connection (TASK_2026_555 Batch 28c).
 */

import 'reflect-metadata';

import type { ConnectionCheckRecord } from '@ptah-extension/shared';
import { ConnectionCheckRecorder } from './connection-check-recorder';

function record(
  reason: ConnectionCheckRecord['reason'],
): ConnectionCheckRecord {
  return {
    status: reason === null ? 'verified' : 'failed',
    reason,
    latencyMs: reason === null ? 92 : null,
    checkedAt: '2026-10-01T12:00:00.000Z',
  };
}

describe('ConnectionCheckRecorder', () => {
  it('has no record for a connection that was never checked', () => {
    expect(new ConnectionCheckRecorder().get('requesty')).toBeUndefined();
  });

  it('keeps the result of a completed check', () => {
    const recorder = new ConnectionCheckRecorder();
    const ticket = recorder.begin('requesty');

    expect(recorder.complete(ticket, record(null))).toBe(true);
    expect(recorder.get('requesty')).toEqual(record(null));
  });

  it('an older check that finishes late never replaces a newer result', () => {
    const recorder = new ConnectionCheckRecorder();
    const older = recorder.begin('requesty');
    const newer = recorder.begin('requesty');

    expect(recorder.complete(newer, record(null))).toBe(true);
    expect(recorder.complete(older, record('timeout'))).toBe(false);
    expect(recorder.get('requesty')).toEqual(record(null));
  });

  it('a newer check replaces an older completed one', () => {
    const recorder = new ConnectionCheckRecorder();
    recorder.complete(recorder.begin('requesty'), record(null));
    recorder.complete(
      recorder.begin('requesty'),
      record('credential-rejected'),
    );

    expect(recorder.get('requesty')?.reason).toBe('credential-rejected');
  });

  it('keeps connections independent', () => {
    const recorder = new ConnectionCheckRecorder();
    const requesty = recorder.begin('requesty');
    recorder.complete(recorder.begin('z-ai'), record('unreachable'));
    recorder.complete(requesty, record(null));

    expect(recorder.get('requesty')?.status).toBe('verified');
    expect(recorder.get('z-ai')?.reason).toBe('unreachable');
  });

  describe('clear (revise round 1, S-1)', () => {
    it('forgets the record of the cleared connection only', () => {
      const recorder = new ConnectionCheckRecorder();
      recorder.complete(recorder.begin('requesty'), record(null));
      recorder.complete(recorder.begin('z-ai'), record(null));

      recorder.clear('requesty');

      expect(recorder.get('requesty')).toBeUndefined();
      expect(recorder.get('z-ai')).toEqual(record(null));
    });

    it('a check that started BEFORE the clear and finishes AFTER it is not recorded', () => {
      const recorder = new ConnectionCheckRecorder();
      const inFlight = recorder.begin('requesty');

      recorder.clear('requesty');

      expect(recorder.complete(inFlight, record(null))).toBe(false);
      expect(recorder.get('requesty')).toBeUndefined();
    });

    it('a check that starts after the clear is recorded', () => {
      const recorder = new ConnectionCheckRecorder();
      recorder.complete(recorder.begin('requesty'), record(null));
      recorder.clear('requesty');

      const after = recorder.begin('requesty');

      expect(recorder.complete(after, record('credential-rejected'))).toBe(
        true,
      );
      expect(recorder.get('requesty')?.reason).toBe('credential-rejected');
    });

    it('isCurrent turns false for a ticket taken before a clear (final review M-1)', () => {
      const recorder = new ConnectionCheckRecorder();
      const inFlight = recorder.begin('requesty');
      expect(recorder.isCurrent(inFlight)).toBe(true);

      recorder.clear('requesty');

      expect(recorder.isCurrent(inFlight)).toBe(false);
      expect(recorder.isCurrent(recorder.begin('requesty'))).toBe(true);
    });

    it('clearing a connection that was never checked is harmless', () => {
      const recorder = new ConnectionCheckRecorder();
      recorder.clear('requesty');
      expect(recorder.get('requesty')).toBeUndefined();
    });
  });

  it('tells listeners which connection was cleared', () => {
    const recorder = new ConnectionCheckRecorder();
    const listener = jest.fn();
    recorder.onClear(listener);
    recorder.begin('z-ai');
    expect(listener).not.toHaveBeenCalled();
    recorder.clear('z-ai');
    expect(listener.mock.calls).toEqual([['z-ai']]);
  });
});
