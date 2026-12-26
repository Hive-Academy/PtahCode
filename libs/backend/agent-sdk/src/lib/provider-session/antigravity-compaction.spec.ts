import { AntigravityCompaction } from './antigravity-compaction';
import type { SessionId } from '@ptah-extension/shared';
it('uses native receipts only and retains automatic drops after templates', () => {
  const tracker = new AntigravityCompaction();
  const id = 'id' as SessionId;
  tracker.observe('model', 23504);
  expect(tracker.finish(id, 'template', false, true)).toEqual([]);
  tracker.observe('model', 12955);
  expect(tracker.finish(id, 'next', false, true)[0]).toMatchObject({
    trigger: 'auto',
  });
  expect(tracker.finish(id, 'compact', true, true)[0]).toMatchObject({
    trigger: 'manual',
  });
});

it.each([49_000, 51_000])(
  'does not reset the transcript when fill recovers to %i',
  (used) => {
    const tracker = new AntigravityCompaction();
    for (const sample of [50_000, 15_000, used])
      tracker.observe('gemini', sample);
    expect(tracker.finish('session' as SessionId, 'turn', false, true)).toEqual(
      [],
    );
  },
);

it('keeps a compaction when the fill only partly grows again in the turn', () => {
  const tracker = new AntigravityCompaction();
  for (const sample of [60_000, 15_000, 42_000])
    tracker.observe('gemini', sample);
  expect(
    tracker
      .finish('session' as SessionId, 'turn', false, true)
      .some((row) => row.eventType === 'compaction_complete'),
  ).toBe(true);
});
