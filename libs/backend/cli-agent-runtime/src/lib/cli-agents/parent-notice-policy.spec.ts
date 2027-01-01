import { ChildNoticeLedger } from './child-notice-ledger';
import {
  decideCompletionWake,
  formatStaleRecapLine,
  isContainedIn,
  normalizeNoticeText,
  QUIET_AFTER_REPORT_MAX_MS,
  staleRecapNote,
  type ChildNoticeFacts,
  type ChildNoticeSnapshot,
  type CompletionWakeInput,
} from './parent-notice-policy';

const BASE_FACTS: ChildNoticeFacts = {
  status: 'completed',
  verdict: 'delivered',
  deliverableSignature: 'a.ts:100',
};

function makeInput(
  overrides: Partial<CompletionWakeInput> = {},
): CompletionWakeInput {
  return {
    turn: 1,
    status: 'completed',
    verdict: 'delivered',
    correction: false,
    stopped: false,
    neverStarted: false,
    handedOff: false,
    hasNotice: false,
    pendingInput: false,
    rollbackFailed: false,
    foundOutsideTaskFolder: false,
    cause: undefined,
    turnRecap: undefined,
    facts: BASE_FACTS,
    ledger: {
      lastToldText: 'Done',
      lastToldAtMs: 1_000,
      lastSeenFacts: BASE_FACTS,
      toldTexts: ['Done'],
    },
    parentMessagedSinceLastTold: false,
    nowMs: 10_000,
    settleMs: 10_000,
    ...overrides,
  };
}

describe('normalizeNoticeText & isContainedIn', () => {
  it('collapses whitespace, lowercases, and strips trailing periods', () => {
    expect(normalizeNoticeText('  PR   Opened. \n')).toBe('pr opened');
  });

  it('checks containment at word boundaries without partial-word matches', () => {
    expect(isContainedIn('PR #42 opened', 'PR #42 opened; CI passed.')).toBe(
      true,
    );
    expect(isContainedIn('verified', 'unverified')).toBe(false);
    expect(isContainedIn('PR opened, CI failed', 'PR opened')).toBe(false);
    expect(isContainedIn('tests failed', 'tests passed')).toBe(false);
    expect(isContainedIn('', 'PR opened')).toBe(false);
  });
});

describe('decideCompletionWake', () => {
  describe('always-wake cases', () => {
    it.each<[string, Partial<CompletionWakeInput>]>([
      ['status other than completed', { status: 'failed' }],
      ['verdict no-deliverable', { verdict: 'no-deliverable' }],
      ['verdict failed', { verdict: 'failed' }],
      ['handedOff', { handedOff: true }],
      ['stopped', { stopped: true }],
      ['neverStarted', { neverStarted: true }],
      ['correction', { correction: true }],
      ['hasNotice', { hasNotice: true }],
      ['rollbackFailed', { rollbackFailed: true }],
      ['cause present', { cause: 'timeout' }],
      ['pendingInput', { pendingInput: true }],
      ['no ledger snapshot', { ledger: undefined }],
      ['nothing told before', { ledger: { lastParentMessageAtMs: 500 } }],
      [
        'parentMessagedSinceLastTold flag',
        { parentMessagedSinceLastTold: true },
      ],
      [
        'ledger lastParentMessageAtMs after lastToldAtMs',
        {
          ledger: {
            lastToldText: 'Done',
            lastToldAtMs: 1_000,
            lastSeenFacts: BASE_FACTS,
            lastParentMessageAtMs: 2_000,
            toldTexts: ['Done'],
          },
        },
      ],
    ])('wakes for %s', (_label, overrides) => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'Done',
          ...overrides,
        }),
      );
      expect(result.wake).toBe(true);
    });

    it.each([
      ['wakes when the parent has not seen it', undefined, true],
      ['stays quiet when the parent has seen it', BASE_FACTS, false],
    ])(
      'found outside the task folder after a recent report: %s',
      (_label, lastSeenFacts, wake) => {
        const result = decideCompletionWake(
          makeInput({
            verdict: 'unverified',
            foundOutsideTaskFolder: true,
            ledger: {
              lastToldText: 'Done',
              lastToldAtMs: 9_000,
              lastSeenFacts,
              openReports: [{ text: 'Done', atMs: 9_000, turn: 1 }],
              toldTexts: ['Done'],
            },
          }),
        );
        expect(result.wake).toBe(wake);
      },
    );

    it('wakes with pendingInput even when a recent report exists', () => {
      const result = decideCompletionWake(
        makeInput({
          pendingInput: true,
          turnRecap: '',
          ledger: {
            lastToldText: 'Blocked on permission',
            lastToldAtMs: 5_000,
            openReports: [
              {
                text: 'Blocked on permission',
                atMs: 5_000,
                turn: 1,
              },
            ],
            toldTexts: ['Blocked on permission'],
          },
          nowMs: 6_000,
          settleMs: 6_000,
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'pending-input' });
    });

    it('wakes when parent messaged after the recent report', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'Paraphrased recap',
          ledger: {
            lastToldText: 'PR opened',
            lastToldAtMs: 5_000,
            openReports: [{ text: 'PR opened', atMs: 5_000, turn: 1 }],
            lastParentMessageAtMs: 6_000,
            toldTexts: ['PR opened'],
          },
          nowMs: 7_000,
          settleMs: 7_000,
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'parent-messaged-since' });
    });
  });

  describe('rule A: completion after a report in this turn', () => {
    it('stays quiet with a paraphrased recap', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'All checks passed and PR is ready for review.',
          ledger: {
            lastToldText: 'Opened PR #42',
            lastToldAtMs: 5_000,
            openReports: [
              {
                text: 'Opened PR #42',
                atMs: 5_000,
                turn: 1,
              },
            ],
            toldTexts: ['Opened PR #42'],
          },
          nowMs: 15_000,
          settleMs: 15_000,
        }),
      );
      expect(result).toEqual({ wake: false, reason: 'quiet-after-report' });
    });

    it('stays quiet with an empty recap', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: '   ',
          ledger: {
            lastToldText: 'Implemented fix',
            lastToldAtMs: 5_000,
            openReports: [
              {
                text: 'Implemented fix',
                atMs: 5_000,
                turn: 1,
              },
            ],
            toldTexts: ['Implemented fix'],
          },
          nowMs: 10_000,
          settleMs: 10_000,
        }),
      );
      expect(result).toEqual({ wake: false, reason: 'quiet-after-report' });
    });

    it('stays quiet at exactly 10 minutes (QUIET_AFTER_REPORT_MAX_MS)', () => {
      expect(QUIET_AFTER_REPORT_MAX_MS).toBe(600_000);
      const result = decideCompletionWake(
        makeInput({
          verdict: 'unverified',
          turnRecap: 'Summary after finishing.',
          ledger: {
            lastToldText: 'PR opened',
            lastToldAtMs: 5_000,
            openReports: [{ text: 'PR opened', atMs: 5_000, turn: 1 }],
            toldTexts: ['PR opened'],
          },
          nowMs: 5_000 + QUIET_AFTER_REPORT_MAX_MS + 50_000,
          settleMs: 5_000 + QUIET_AFTER_REPORT_MAX_MS,
        }),
      );
      expect(result).toEqual({ wake: false, reason: 'quiet-after-report' });
    });

    it('treats a report timestamp after settleMs as 0 gap and stays quiet', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'Paraphrase',
          ledger: {
            lastToldText: 'Report sent',
            lastToldAtMs: 10_500,
            openReports: [
              {
                text: 'Report sent',
                atMs: 10_500,
                turn: 1,
              },
            ],
            toldTexts: ['Report sent'],
          },
          nowMs: 11_000,
          settleMs: 10_000,
        }),
      );
      expect(result).toEqual({ wake: false, reason: 'quiet-after-report' });
    });

    it('wakes with gap 10 min + 1 ms', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'PR opened',
          ledger: {
            lastToldText: 'PR opened',
            lastToldAtMs: 5_000,
            openReports: [{ text: 'PR opened', atMs: 5_000, turn: 1 }],
            toldTexts: ['PR opened'],
          },
          nowMs: 5_000 + QUIET_AFTER_REPORT_MAX_MS + 1,
          settleMs: 5_000 + QUIET_AFTER_REPORT_MAX_MS + 1,
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'long-gap-after-report' });
    });
  });

  describe('rule B: no report in this turn', () => {
    it('stays quiet when turnRecap is empty and facts match lastSeenFacts', () => {
      const ledger: ChildNoticeSnapshot = {
        lastToldText: 'Finished step 1.',
        lastToldAtMs: 2_000,
        lastSeenFacts: BASE_FACTS,
        lastParentMessageAtMs: 1_500,
        toldTexts: ['Finished step 1.'],
      };
      const result = decideCompletionWake(
        makeInput({
          turnRecap: '   ',
          ledger,
        }),
      );
      expect(result).toEqual({
        wake: false,
        reason: 'quiet-duplicate-completion',
      });
    });

    it('stays quiet when turnRecap equals an earlier text in toldTexts', () => {
      const ledger: ChildNoticeSnapshot = {
        lastToldText: 'Later notice',
        lastToldAtMs: 3_000,
        lastSeenFacts: BASE_FACTS,
        toldTexts: ['Finished step 1.', 'Carried paraphrase', 'Later notice'],
      };
      const result = decideCompletionWake(
        makeInput({
          turnRecap: '  carried  paraphrase. ',
          ledger,
        }),
      );
      expect(result).toEqual({
        wake: false,
        reason: 'quiet-duplicate-completion',
      });
    });

    it('stays quiet when turnRecap is contained in an earlier text in toldTexts', () => {
      const ledger: ChildNoticeSnapshot = {
        lastToldText: 'Done',
        lastToldAtMs: 3_000,
        lastSeenFacts: BASE_FACTS,
        toldTexts: ['PR #42 opened, CI passed and ready for review.', 'Done'],
      };
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'PR #42 opened',
          ledger,
        }),
      );
      expect(result).toEqual({
        wake: false,
        reason: 'quiet-duplicate-completion',
      });
    });

    it('wakes when turnRecap is new even if facts match', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'Done with extra fix',
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'new-recap-or-facts' });
    });

    it('wakes when facts changed even if recap matches an earlier told text', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'Done',
          facts: { ...BASE_FACTS, deliverableSignature: 'a.ts:250' },
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'new-recap-or-facts' });
    });

    it('wakes when lastSeenFacts is missing', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: '',
          ledger: {
            lastToldText: 'Done',
            lastToldAtMs: 2_000,
            toldTexts: ['Done'],
          },
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'new-recap-or-facts' });
    });

    it('wakes on unsafe pair with no report: "PR opened" vs "PR opened, CI failed"', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'PR opened, CI failed',
          ledger: {
            lastToldText: 'PR opened',
            lastToldAtMs: 5_000,
            lastSeenFacts: BASE_FACTS,
            toldTexts: ['PR opened'],
          },
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'new-recap-or-facts' });
    });

    it('wakes on unsafe pair with no report: "tests passed" vs "tests failed"', () => {
      const result = decideCompletionWake(
        makeInput({
          turnRecap: 'tests failed',
          ledger: {
            lastToldText: 'tests passed',
            lastToldAtMs: 5_000,
            lastSeenFacts: BASE_FACTS,
            toldTexts: ['tests passed'],
          },
        }),
      );
      expect(result).toEqual({ wake: true, reason: 'new-recap-or-facts' });
    });
  });

  describe('replay: policy + ledger together', () => {
    it('suppresses paraphrased, empty, and repeated recaps after a report, then wakes on new recap and failure', () => {
      const ledger = new ChildNoticeLedger();
      const childKey = 'session-child-replay';
      const reportText = 'Blocker: auth migration needs API key scope X.';
      const paraphraseRecap =
        'Paused work because the auth migration is waiting on scope X.';
      const newRecap = 'Received scope X and completed the auth migration.';

      // 1. Child sends a report (wakes parent once).
      ledger.recordReportSent(childKey, reportText, 1, 10_000);

      // 2. Completion turn 1 with a paraphrase -> quiet (Rule A), carried.
      const turn1Decision = decideCompletionWake(
        makeInput({
          turnRecap: paraphraseRecap,
          facts: BASE_FACTS,
          ledger: ledger.snapshot(childKey),
          nowMs: 40_000,
          settleMs: 40_000,
        }),
      );
      expect(turn1Decision).toEqual({
        wake: false,
        reason: 'quiet-after-report',
      });
      ledger.recordQuietCompletion(childKey, BASE_FACTS, 1, paraphraseRecap);

      // 3. Completion turn 2 with empty recap -> quiet (Rule B).
      const turn2Decision = decideCompletionWake(
        makeInput({
          turnRecap: '   ',
          facts: BASE_FACTS,
          ledger: ledger.snapshot(childKey),
          nowMs: 70_000,
          settleMs: 70_000,
        }),
      );
      expect(turn2Decision).toEqual({
        wake: false,
        reason: 'quiet-duplicate-completion',
      });
      ledger.recordQuietCompletion(childKey, BASE_FACTS, 2);

      // 4. Completion turn 3 with the old paraphrase recap again -> quiet (Rule B).
      const turn3Decision = decideCompletionWake(
        makeInput({
          turnRecap: paraphraseRecap,
          facts: BASE_FACTS,
          ledger: ledger.snapshot(childKey),
          nowMs: 90_000,
          settleMs: 90_000,
        }),
      );
      expect(turn3Decision).toEqual({
        wake: false,
        reason: 'quiet-duplicate-completion',
      });
      ledger.recordQuietCompletion(childKey, BASE_FACTS, 3, paraphraseRecap);

      // 5. Completion turn 4 with a NEW recap and no report -> wakes.
      const turn4Decision = decideCompletionWake(
        makeInput({
          turnRecap: newRecap,
          facts: BASE_FACTS,
          ledger: ledger.snapshot(childKey),
          nowMs: 120_000,
          settleMs: 120_000,
        }),
      );
      expect(turn4Decision).toEqual({
        wake: true,
        reason: 'new-recap-or-facts',
      });
      ledger.recordCompletionTold(childKey, BASE_FACTS, newRecap, 4, 120_000);

      // 6. Failed completion -> wakes.
      const failedFacts: ChildNoticeFacts = {
        ...BASE_FACTS,
        status: 'failed',
        verdict: 'failed',
      };
      const turn5Decision = decideCompletionWake(
        makeInput({
          status: 'failed',
          verdict: 'failed',
          turnRecap: 'Migration command exited with code 1.',
          facts: failedFacts,
          ledger: ledger.snapshot(childKey),
          nowMs: 150_000,
          settleMs: 150_000,
        }),
      );
      expect(turn5Decision).toEqual({
        wake: true,
        reason: 'status-not-completed',
      });
    });
  });
});

describe('staleRecapNote & formatStaleRecapLine', () => {
  it('returns undefined when recap is newer than or equal to parent message', () => {
    expect(staleRecapNote(undefined, 2_000)).toBeUndefined();
    expect(staleRecapNote(2_000, undefined)).toBeUndefined();
    expect(staleRecapNote(2_000, 2_000)).toBeUndefined();
    expect(staleRecapNote(3_000, 2_000)).toBeUndefined();
    expect(formatStaleRecapLine('All green', 3_000, 2_000)).toBe(
      'Last message: All green',
    );
  });

  it('qualifies a stale recap older than the parent message with HH:MM', () => {
    const parentAt = new Date(2026, 5, 1, 9, 5, 0).getTime();
    const recapAt = parentAt - 60_000;
    expect(staleRecapNote(recapAt, parentAt)).toBe(
      'written before your last message to this child at 09:05',
    );
    expect(formatStaleRecapLine('  Old recap  ', recapAt, parentAt)).toBe(
      'Last message (written before your last message to this child at 09:05): Old recap',
    );
  });
});
