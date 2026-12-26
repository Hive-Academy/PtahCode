import type { SessionId } from '@ptah-extension/shared';
import { AntigravityCompaction } from './antigravity-compaction';

it.each([49_000, 51_000])(
  'does not reset the transcript when fill recovers to %i',
  (used) => {
    const tracker = new AntigravityCompaction();
    for (const sample of [50_000, 15_000, used])
      tracker.observe('gemini', sample);
    expect(
      tracker.finish('session' as SessionId, 'turn', 'prompt', true),
    ).toEqual([]);
  },
);

it('keeps a compaction when the fill only partly grows again in the turn', () => {
  const tracker = new AntigravityCompaction();
  for (const sample of [60_000, 15_000, 42_000])
    tracker.observe('gemini', sample);
  expect(
    tracker
      .finish('session' as SessionId, 'turn', 'prompt', true)
      .some((row) => row.eventType === 'compaction_complete'),
  ).toBe(true);
});
