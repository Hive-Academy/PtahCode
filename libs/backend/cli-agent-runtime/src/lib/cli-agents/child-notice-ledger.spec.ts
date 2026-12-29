import 'reflect-metadata';
import {
  CHILD_NOTICE_LEDGER_MAX_CHILDREN,
  CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS,
  ChildNoticeLedger,
} from './child-notice-ledger';
import type { ChildNoticeFacts } from './parent-notice-policy';

const FACTS: ChildNoticeFacts = {
  status: 'completed',
  verdict: 'delivered',
  deliverableSignature: 'file.ts:10',
};

const UPDATED_FACTS: ChildNoticeFacts = {
  status: 'completed',
  verdict: 'delivered',
  deliverableSignature: 'file.ts:42',
};

describe('ChildNoticeLedger', () => {
  it('records reports, woken completions, quiet completions, parent messages, and forget', () => {
    const ledger = new ChildNoticeLedger();
    expect(ledger.snapshot('c1')).toBeUndefined();

    ledger.recordReportSent('c1', 'PR opened', 1_000);
    expect(ledger.snapshot('c1')).toEqual({
      lastToldText: 'PR opened',
      lastToldAtMs: 1_000,
      reportSinceCompletion: { text: 'PR opened', atMs: 1_000 },
      toldTexts: ['PR opened'],
    });

    ledger.recordCompletionTold('c1', FACTS, 'Done', 2_000);
    expect(ledger.snapshot('c1')).toEqual({
      lastToldText: 'Done',
      lastToldAtMs: 2_000,
      lastSeenFacts: FACTS,
      toldTexts: ['PR opened', 'Done'],
    });

    ledger.recordReportSent('c1', 'Extra detail', 3_000);
    ledger.recordQuietCompletion('c1', UPDATED_FACTS, 'Carried recap', 4_000);
    expect(ledger.snapshot('c1')).toEqual({
      lastToldText: 'Extra detail',
      lastToldAtMs: 3_000,
      lastSeenFacts: UPDATED_FACTS,
      toldTexts: ['PR opened', 'Done', 'Extra detail', 'Carried recap'],
    });

    // Empty completion text is not appended to toldTexts.
    ledger.recordCompletionTold('c1', UPDATED_FACTS, '   ', 4_500);
    expect(ledger.snapshot('c1')?.toldTexts).toEqual([
      'PR opened',
      'Done',
      'Extra detail',
      'Carried recap',
    ]);

    ledger.markParentMessage('c1', 5_000);
    ledger.markParentMessage('c1', 4_500);
    expect(ledger.snapshot('c1')?.lastParentMessageAtMs).toBe(5_000);

    ledger.forget('c1');
    expect(ledger.snapshot('c1')).toBeUndefined();
  });

  it('creates a record on recordQuietCompletion when the child has no record yet without setting lastToldAtMs', () => {
    const ledger = new ChildNoticeLedger();
    ledger.recordQuietCompletion('new-child', FACTS, 'First quiet note', 1_000);

    expect(ledger.snapshot('new-child')).toEqual({
      lastSeenFacts: FACTS,
      toldTexts: ['First quiet note'],
    });
    expect(ledger.snapshot('new-child')?.lastToldAtMs).toBeUndefined();
  });

  it('keeps only the last 8 distinct texts in toldTexts', () => {
    expect(CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS).toBe(8);
    const ledger = new ChildNoticeLedger();

    for (let i = 1; i <= 10; i++) {
      ledger.recordReportSent('c1', `note-${i}`, i * 100);
    }

    expect(ledger.snapshot('c1')?.toldTexts).toEqual([
      'note-3',
      'note-4',
      'note-5',
      'note-6',
      'note-7',
      'note-8',
      'note-9',
      'note-10',
    ]);

    // Repeating an existing text moves it to the end without duplicating.
    ledger.recordQuietCompletion('c1', FACTS, '  Note-3. ', 2_000);
    expect(ledger.snapshot('c1')?.toldTexts).toEqual([
      'note-4',
      'note-5',
      'note-6',
      'note-7',
      'note-8',
      'note-9',
      'note-10',
      '  Note-3. ',
    ]);
  });

  it('evicts the oldest children beyond the 500-child cap', () => {
    const ledger = new ChildNoticeLedger();
    for (let i = 0; i < CHILD_NOTICE_LEDGER_MAX_CHILDREN + 10; i++) {
      ledger.recordReportSent(`child-${i}`, `msg-${i}`, i);
    }

    expect(ledger.size).toBe(CHILD_NOTICE_LEDGER_MAX_CHILDREN);
    expect(ledger.snapshot('child-0')).toBeUndefined();
    expect(ledger.snapshot('child-9')).toBeUndefined();
    expect(ledger.snapshot('child-10')).toBeDefined();
    expect(
      ledger.snapshot(`child-${CHILD_NOTICE_LEDGER_MAX_CHILDREN + 9}`),
    ).toBeDefined();
  });
});
