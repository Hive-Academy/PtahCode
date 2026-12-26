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
