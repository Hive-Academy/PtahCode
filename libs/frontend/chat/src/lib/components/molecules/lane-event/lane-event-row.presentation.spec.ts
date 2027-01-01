import {
  deriveLaneEventPresentation,
  laneRowOutcome,
  parseLaneCompletion,
} from './lane-event-row.presentation';
import { Check, FileText, TriangleAlert } from 'lucide-angular';
import type { LaneEventRow } from './lane-event-row.types';

const envelope = (lines: string[] = []) =>
  [
    'Lane Claude finished: completed (exit code 0) after 26s.',
    'Task: Read alpha.md and report the first line.',
    ...lines,
    'Reports sent by this lane before it ended: 1.',
    'CLI Session ID: session-42 — pass it as resume_session_id to continue this lane instead of respawning it.',
    'Next: read the lane output and check its claims.',
  ].join('\n');
const row = (overrides: Partial<LaneEventRow> = {}): LaneEventRow => ({
  rowKey: 'm1',
  agentId: 'a',
  agent: 'Claude',
  cli: 'claude',
  peerLabel: 'claude · Claude',
  events: [
    {
      kind: 'report',
      body: 'Fixed the issue.\nMore detail',
      timestamp: 1,
      key: 'r1',
      messageId: 'r1',
    },
    {
      kind: 'completed',
      status: 'completed',
      verdict: 'delivered',
      body: envelope(['Deliverables:', '- a.md — 44 bytes']),
      timestamp: 2,
      key: 'c1',
      messageId: 'c1',
    },
  ],
  earlier: [],
  liveLane: false,
  ...overrides,
});

describe('parseLaneCompletion', () => {
  it('parses a delivered envelope into fields and strips resume instructions', () => {
    const result = parseLaneCompletion(
      envelope(['Deliverables:', '- a.md — 44 bytes']),
    );
    expect(result).toMatchObject({
      status: 'completed',
      duration: '26s',
      exitCode: 0,
      reports: 1,
      task: 'Read alpha.md and report the first line.',
      cliSessionId: 'session-42',
      deliverables: [{ path: 'a.md', state: '44 bytes', written: true }],
      extra: [],
    });
  });

  it('reads a file found outside the task folder as not written, with its note in the state', () => {
    const result = parseLaneCompletion(
      envelope(['Deliverables:', '- /w/a.md — 9 bytes (found outside the task folder, check by hand)']),
    );
    expect(result.deliverables).toEqual([
      { path: '/w/a.md', state: '9 bytes (found outside the task folder, check by hand)', written: false },
    ]);
    expect(result.extra).toEqual([]);
  });

  it('shows none declared without orchestrator advice for an unverified envelope', () => {
    const result = parseLaneCompletion(
      envelope([
        'Deliverables: none were declared at spawn, so nothing was checked. Read the lane output before you trust this result, and declare "deliverables" at spawn next time.',
      ]),
    );
    expect(result.deliverables).toBeNull();
    expect(result.extra).toEqual([]);
  });

  it('keeps a failed report delivery and its recovery step visible', () => {
    const body = envelope([
      'Report delivery: 0 sent; 1 failed.',
      'Next: 1 report attempts failed; inspect the lane output and deliverable.',
    ]);
    const result = parseLaneCompletion(body);
    expect(result.reportsFailed).toBe(1);
    expect(result.extra).toEqual([
      'Report delivery: 0 sent; 1 failed.',
      'Next: 1 report attempts failed; inspect the lane output and deliverable.',
    ]);
    const stats = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            status: 'completed',
            verdict: 'delivered',
            body,
            timestamp: 1,
            key: 'm',
            messageId: 'm',
          },
        ],
      }),
    ).stats;
    expect(stats[0]).toEqual({
      label: 'Failed reports',
      value: '1',
      compact: '1 failed report',
    });
  });

  it('adds no failed-report stat when every report was delivered', () => {
    expect(
      parseLaneCompletion(envelope(['Report delivery: 1 sent; 0 failed.']))
        .reportsFailed,
    ).toBe(0);
  });

  it('tracks a declared but missing deliverable', () => {
    expect(
      parseLaneCompletion(envelope(['Deliverables:', '- absent.md — MISSING']))
        .deliverables,
    ).toEqual([{ path: 'absent.md', state: 'MISSING', written: false }]);
  });

  it('parses failure and exit 1', () => {
    expect(
      parseLaneCompletion(
        'Lane Claude finished: failed (exit code 1) after 3s.',
      ),
    ).toMatchObject({ status: 'failed', exitCode: 1, duration: '3s' });
  });

  it('parses timeout', () => {
    expect(
      parseLaneCompletion(
        'Lane Claude finished: timeout (exit code 124) after 2m 3s.',
      ),
    ).toMatchObject({ status: 'timeout', exitCode: 124, duration: '2m 3s' });
  });

  it('keeps multiple deliverables and their states', () => {
    expect(
      parseLaneCompletion(
        envelope([
          'Deliverables:',
          '- a.md — 44 bytes',
          '- b.md — EMPTY',
          '- c.md — 12 bytes (NOT written by this run)',
        ]),
      ).deliverables,
    ).toEqual([
      { path: 'a.md', state: '44 bytes', written: true },
      { path: 'b.md', state: 'EMPTY', written: false },
      {
        path: 'c.md',
        state: '12 bytes (NOT written by this run)',
        written: false,
      },
    ]);
  });

  it('passes unknown envelope lines through as plain text', () => {
    expect(
      parseLaneCompletion(
        envelope(['Role: tester', 'MCP warning: unavailable']),
      ).extra,
    ).toEqual(['Role: tester', 'MCP warning: unavailable']);
  });

  it('strips Next, advice, and resume boilerplate', () => {
    const parsed = parseLaneCompletion(
      envelope([
        'Read the lane output before you trust this result.',
        'declare "deliverables" next time.',
      ]),
    );
    expect(parsed.extra).toEqual([]);
    expect(parsed.cliSessionId).toBe('session-42');
    expect(JSON.stringify(parsed)).not.toMatch(
      /Next:|resume_session_id|trust this result|declare "deliverables"/,
    );
  });
});

describe('deriveLaneEventPresentation', () => {
  it.each([
    [
      'budget',
      'delivered',
      'Budget stop',
      'need',
      'Stopped by budget after 26s',
    ],
    ['budget', 'failed', 'Budget stop', 'need', 'Stopped by budget after 26s'],
    [
      'duration',
      'no-deliverable',
      'Budget stop',
      'need',
      'Stopped by budget after 26s',
    ],
    [
      'telemetry-unavailable',
      'unverified',
      'Budget stop',
      'need',
      'Stopped by budget after 26s',
    ],
    ['repeat-call', 'delivered', 'Stopped', 'neutral', 'Stopped after 26s'],
    [undefined, 'delivered', 'Stopped', 'neutral', 'Stopped after 26s'],
    [undefined, 'failed', 'Stopped', 'neutral', 'Stopped after 26s'],
    ['usage-limit', 'failed', 'Failed', 'err', 'Failed after 26s'],
    ['auth', 'failed', 'Failed', 'err', 'Failed after 26s'],
    [undefined, 'stopped', 'Stopped', 'neutral', 'Stopped after 26s'],
  ] as const)(
    'labels stopped lane (%s, %s)',
    (stopReason, verdict, label, tone, summary) => {
      const result = deriveLaneEventPresentation(
        row({
          events: [
            {
              kind: 'completed',
              status: 'stopped',
              stopReason,
              verdict,
              body: row()
                .events[1].body.replace(
                  'finished: completed',
                  'finished: stopped',
                )
                .replace(
                  '44 bytes',
                  verdict === 'no-deliverable' ? 'MISSING' : '44 bytes',
                ),
              timestamp: 2,
              key: 'c',
              messageId: 'c',
            },
          ],
        }),
      );
      expect(result.chip).toMatchObject({ label, tone });
      expect(result.summary).toBe(summary);
      expect(result.stats.map((stat) => stat.compact)).toContain(
        verdict === 'no-deliverable' ? '0/1 files' : '1/1 files',
      );
      if (verdict === 'no-deliverable')
        expect(result.stats.map((stat) => stat.compact)).toContain(
          'No deliverable',
        );
      if (verdict === 'unverified')
        expect(result.stats.map((stat) => stat.compact)).toContain(
          'Unverified',
        );
    },
  );

  it('reads a stopped verdict as a neutral stop even when the status line is missing', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            verdict: 'stopped',
            body: 'Lane Claude ended.',
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.chip).toMatchObject({ label: 'Stopped', tone: 'neutral' });
    expect(result.summary).not.toContain('Failed');
  });

  it('shows Running only for a live report row without a later completion', () => {
    const report = row({
      liveLane: true,
      events: [
        {
          kind: 'report',
          body: 'Still working',
          timestamp: 1,
          key: 'r',
          messageId: 'r',
        },
      ],
    });
    expect(
      deriveLaneEventPresentation(report, null, false, 'running').chip.label,
    ).toBe('Running');
    expect(
      deriveLaneEventPresentation(report, null, true, 'running').chip,
    ).toEqual({ label: 'Report', tone: 'neutral', icon: FileText });
    expect(
      deriveLaneEventPresentation(report, null, false, 'completed').chip.label,
    ).toBe('Report');
    expect(deriveLaneEventPresentation(report).chip.label).toBe('Report');
  });
  it('uses the latest report first line, never task text, and one chip', () => {
    const result = deriveLaneEventPresentation(row());
    expect(result.summary).toBe('Fixed the issue.');
    expect(result.chip.label).toBe('Completed');
    expect(result.peerTitle).toBeNull();
    expect(result.stats.map((stat) => stat.compact)).toEqual([
      '26s',
      '1 report',
      '1/1 files',
    ]);
    expect(result.files).toEqual([]);
  });

  it('shows unverified as completed with a quiet deliverables hint', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            verdict: 'unverified',
            body: envelope([
              'Deliverables: none were declared at spawn, so nothing was checked.',
            ]),
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.chip).toEqual({
      label: 'Completed',
      tone: 'done',
      icon: Check,
      title: 'deliverables not checked',
    });
    expect(
      result.stats.some(
        (stat) => stat.label === 'Verdict' || stat.label === 'Deliverables',
      ),
    ).toBe(false);
  });

  it('shows the newest completion by its time when every completion has one, else the last arrival', () => {
    const completion = (key: string, status: string, verdict: string, completedAt?: number) => ({
      kind: 'completed' as const,
      status,
      verdict,
      body: envelope(),
      timestamp: 2,
      key,
      messageId: key,
      ...(completedAt !== undefined ? { completedAt } : {}),
    });
    const chip = (events: LaneEventRow['events']) => deriveLaneEventPresentation(row({ events })).chip.label;
    // A late notice of an older success does not hide the newer failure, in both arrival orders.
    expect(chip([completion('c1', 'failed', 'failed', 30), completion('c2', 'completed', 'delivered', 20)])).toBe('Failed');
    expect(chip([completion('c1', 'completed', 'delivered', 20), completion('c2', 'failed', 'failed', 30)])).toBe('Failed');
    expect(chip([completion('c1', 'completed', 'delivered', 40), completion('c2', 'failed', 'failed', 30)])).toBe('Completed');
    // Equal times prefer the one that needs attention.
    expect(chip([completion('c1', 'failed', 'failed', 30), completion('c2', 'completed', 'delivered', 30)])).toBe('Failed');
    // One completion without a time: the arrival order decides, as before.
    expect(chip([completion('c1', 'failed', 'failed', 30), completion('c2', 'completed', 'delivered')])).toBe('Completed');
  });

  it('says to check by hand, not "not checked", for a file found outside the task folder', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            status: 'completed',
            verdict: 'unverified',
            body: envelope(['Deliverables:', '- /w/a.md — 9 bytes (found outside the task folder, check by hand)']),
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.chip.label).toBe('Completed');
    expect(result.chip.title).toBe('a deliverable was found outside the task folder: check it by hand');
  });

  it('keeps no-deliverable incomplete with the warning tone', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            verdict: 'no-deliverable',
            body: envelope([
              'Deliverables: none were declared at spawn, so nothing was checked.',
            ]),
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.chip.label).toBe('Incomplete · no deliverable');
    expect(result.chip.tone).toBe('need');
    expect(result.chip.icon).toBe(TriangleAlert);
    expect(
      result.stats.some(
        (stat) => stat.label === 'Verdict' || stat.label === 'Deliverables',
      ),
    ).toBe(false);
  });

  it.each([
    ['failed', 'failed', 'Failed'],
    ['failed', 'timeout', 'Timed out'],
    ['no-deliverable', 'completed', 'Incomplete · no deliverable'],
  ])('mutes a %s card that is stale instead of alarming', (verdict, status, label) => {
    const failing = row({
      events: [
        {
          kind: 'completed',
          status,
          verdict,
          body: envelope(),
          timestamp: 2,
          key: 'c',
          messageId: 'c',
        },
      ],
    });
    const current = deriveLaneEventPresentation(failing);
    expect(current.chip.label).toBe(label);
    expect(['err', 'need']).toContain(current.chip.tone);

    const superseded = deriveLaneEventPresentation(failing, null, false, null, 'superseded');
    expect(superseded.chip).toMatchObject({ label: 'Superseded', tone: 'neutral' });
    expect(superseded.chip.title).toContain('a later run finished this work');
  });

  it('keeps the first Task and CLI Session ID line when a recap repeats the prefixes', () => {
    const result = parseLaneCompletion(
      `${envelope(['Recap of the child:', 'Task: a different task'])}\nCLI Session ID: session-other — pass it as resume_session_id to continue this lane instead of respawning it.`,
    );
    expect(result.task).toBe('Read alpha.md and report the first line.');
    expect(result.cliSessionId).toBe('session-42');
  });

  it('reads the header once and accepts a session id only in the producer form', () => {
    const body = [
      'Lane Claude finished: failed (exit code 1) after 26s.',
      'Task: Read alpha.md and report the first line.',
      'Deliverables: none were declared at spawn, so nothing was checked.',
      'Reports sent by this lane before it ended: 0.',
      'Recap quoted from the lane:',
      'Lane Claude finished: completed (exit code 0) after 3s.',
      'Task: quoted task',
      'CLI Session ID: quoted-id',
    ].join('\n');
    const result = parseLaneCompletion(body);
    expect(result).toMatchObject({ status: 'failed', exitCode: 1, duration: '26s' });
    expect(result.task).toBe('Read alpha.md and report the first line.');
    expect(result.cliSessionId).toBeUndefined();
  });

  it('reads no field from the lane report quoted after the closing report line', () => {
    const body = `${envelope(['Deliverables:', '- a.md — 44 bytes'])}\nClosing report:\nDeliverables:\nReports sent by this lane before it ended: 9.\nTask: quoted`;
    const result = parseLaneCompletion(body);
    expect(result.deliverables).toEqual([{ path: 'a.md', state: '44 bytes', written: true }]);
    expect(result.reports).toBe(1);
    expect(result.task).toBe('Read alpha.md and report the first line.');
    expect(result.extra).toContain('Closing report:');
  });

  it('does not read a handed-off child session as finished well', () => {
    const handedOff = row({
      events: [
        { kind: 'completed', status: 'handed-off', verdict: 'unverified', body: envelope(), timestamp: 2, key: 'c', messageId: 'c' },
      ],
    });
    expect(laneRowOutcome(handedOff).finishedWell).toBe(false);
    expect(laneRowOutcome(row()).finishedWell).toBe(true);
  });

  it('leaves a delivered card alone when a stale reason is passed', () => {
    const result = deriveLaneEventPresentation(row(), null, false, null, 'superseded');
    expect(result.chip.label).toBe('Completed');
    expect(result.chip.tone).toBe('done');
  });

  it('shows concise failure and timeout status with only nonzero exit', () => {
    const failure = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            status: 'failed',
            verdict: 'failed',
            body: 'Lane Claude finished: failed (exit code 1) after 3s.',
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(failure.chip.label).toBe('Failed');
    expect(failure.summary).toBe('Failed after 3s (exit 1)');
    expect(failure.stats.map((stat) => stat.compact)).toContain('exit 1');
    const timeout = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            status: 'timeout',
            verdict: 'failed',
            body: 'Lane Claude finished: timeout (exit code 124) after 2m 3s.',
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(timeout.chip).toMatchObject({ label: 'Timed out', tone: 'err' });
    expect(timeout.summary).toBe('Timed out after 2m 3s');
  });

  it.each([
    ['failed', 'failed'],
    ['timeout', 'failed'],
    ['stopped', 'failed'],
  ])('uses the latest report line for %s rows', (status, verdict) => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'report',
            body: 'Earlier result',
            timestamp: 1,
            key: 'r1',
            messageId: 'r1',
          },
          {
            kind: 'report',
            body: 'Final result\nMore detail',
            timestamp: 2,
            key: 'r2',
            messageId: 'r2',
          },
          {
            kind: 'completed',
            status,
            verdict,
            body: `Lane Claude finished: ${status} after 26s.`,
            timestamp: 3,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.summary).toBe('Final result');
  });

  it('keeps the budget summary when the lane also reported progress', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'report',
            body: 'Partial result',
            timestamp: 1,
            key: 'r',
            messageId: 'r',
          },
          {
            kind: 'completed',
            status: 'stopped',
            stopReason: 'budget',
            verdict: 'failed',
            body: 'Lane Claude finished: stopped after 26s.',
            timestamp: 2,
            key: 'c',
            messageId: 'c',
          },
        ],
      }),
    );
    expect(result.summary).toBe('Stopped by budget after 26s');
  });

  it('ignores exit text in the task and keeps completion stats after a later report', () => {
    const result = deriveLaneEventPresentation(
      row({
        events: [
          {
            kind: 'completed',
            status: 'completed',
            body: 'Lane Claude finished: completed after 4s.\nTask: Debug (exit code 1)',
            timestamp: 1,
            key: 'c',
            messageId: 'c',
          },
          {
            kind: 'report',
            body: 'Late result\nDetails',
            timestamp: 2,
            key: 'r',
            messageId: 'r',
          },
        ],
      }),
    );
    expect(result.summary).toBe('Late result');
    expect(result.stats.map((stat) => stat.compact)).toContain('4s');
    expect(result.stats.some((stat) => stat.label === 'Exit')).toBe(false);
  });

  it('shows only real monitor lane totals and keeps a distinct peer label in title', () => {
    const result = deriveLaneEventPresentation(
      row({ peerLabel: 'Other sender' }),
      {
        model: 'fallback',
        usageTotals: { model: 'sonnet', totalTokens: 1250, costUsd: 0.023 },
      },
    );
    expect(result.peerTitle).toBe('Other sender');
    expect(result.stats.map((stat) => stat.label)).toEqual(
      expect.arrayContaining([
        'Lane total model',
        'Lane total tokens',
        'Lane total cost',
      ]),
    );
  });
});
