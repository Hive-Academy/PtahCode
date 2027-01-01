import {
  createExecutionChatMessage,
  laneEnvelopePeerLabel,
  parseJoinedLaneNotices,
  type ExecutionChatMessage,
} from '@ptah-extension/shared';
import {
  groupLaneEvents,
  laneMetricsForRow,
  laneRowsBeforeCompletion,
  newestLaneRowKeys,
  sameLaneMonitorSnapshot,
  staleLaneRows,
} from './transcript-lane-events';

const envelope = (
  id: string,
  agentId = 'a',
  kind: 'report' | 'completed' = 'report',
  peer = true,
): ExecutionChatMessage =>
  createExecutionChatMessage({
    id,
    role: 'user',
    timestamp: Number(id.replace(/\D/g, '')) || 1,
    rawContent: `<agent-${kind === 'report' ? 'report' : 'lane-completed'} agent-id="${agentId}" agent="Agent ${agentId}" cli="codex">Body ${id}</agent-${kind === 'report' ? 'report' : 'lane-completed'}>`,
    ...(peer ? { inboundPeer: { label: 'codex · Agent' } } : {}),
  });
const assistant = (id: string): ExecutionChatMessage =>
  createExecutionChatMessage({ id, role: 'assistant', timestamp: 10 });
const sdkEnvelope = (
  id: string,
  from = 'ad589f82c811f90e5',
  peerLabel = 'researcher-expert',
): ExecutionChatMessage =>
  createExecutionChatMessage({
    id,
    role: 'user',
    timestamp: Number(id.replace(/\D/g, '')) || 1,
    rawContent: `Another Claude session sent a message:\n<agent-message from="${from}">\nFinding ${id}\n</agent-message>\n\nThat "other Claude session" is an agent working inside this same session.`,
    inboundPeer: { label: peerLabel },
  });

describe('groupLaneEvents', () => {
  it('merges a contiguous report and completion without changing slot keys or order', () => {
    const messages = [envelope('m1'), envelope('m2', 'a', 'completed')];
    const slots = groupLaneEvents(messages, new Set(['a']));
    expect([...slots.keys()]).toEqual(messages.map((message) => message.id));
    expect(slots.get('m1')).toMatchObject({
      kind: 'row',
      row: {
        rowKey: 'm1',
        liveLane: true,
        events: [{ messageId: 'm1' }, { messageId: 'm2' }],
      },
    });
    expect(slots.get('m2')).toEqual({ kind: 'merged', rowKey: 'm1' });
    expect([...groupLaneEvents(messages, new Set()).keys()]).toEqual([
      ...slots.keys(),
    ]);
  });

  it('merges SDK subagent reports from the same sender and strips the SDK wrapper', () => {
    const slots = groupLaneEvents(
      [sdkEnvelope('m1'), sdkEnvelope('m2')],
      new Set(),
    );
    expect(slots.get('m1')).toMatchObject({
      kind: 'row',
      row: {
        agentId: 'ad589f82c811f90e5',
        agent: 'researcher-expert',
        cli: 'subagent',
        events: [
          { kind: 'report', body: 'Finding m1' },
          { kind: 'report', body: 'Finding m2' },
        ],
      },
    });
    expect(slots.get('m2')).toEqual({ kind: 'merged', rowKey: 'm1' });
  });

  it('uses the short from id when an SDK subagent has no peer label', () => {
    const slots = groupLaneEvents(
      [sdkEnvelope('m1', 'abcdef123456', ' ')],
      new Set(),
    );
    expect(slots.get('m1')).toMatchObject({
      kind: 'row',
      row: { agent: 'abcdef12', cli: 'subagent', peerLabel: 'peer session' },
    });
  });

  it('starts a new row after an assistant message and lists earlier events', () => {
    const slots = groupLaneEvents(
      [envelope('m1'), assistant('reply'), envelope('m2', 'a', 'completed')],
      new Set(),
    );
    expect(slots.get('m2')).toMatchObject({
      kind: 'row',
      row: { rowKey: 'm2', earlier: [{ messageId: 'm1' }], liveLane: false },
    });
  });

  it('keeps A, B, A in three chronological rows', () => {
    const slots = groupLaneEvents(
      [
        envelope('m1', 'a'),
        envelope('m2', 'b'),
        envelope('m3', 'a', 'completed'),
      ],
      new Set(),
    );
    expect([...slots.values()].map((slot) => slot.kind)).toEqual([
      'row',
      'row',
      'row',
    ]);
    expect(slots.get('m3')).toMatchObject({
      kind: 'row',
      row: { rowKey: 'm3', earlier: [{ messageId: 'm1' }] },
    });
    const newest = newestLaneRowKeys(slots);
    expect([...laneRowsBeforeCompletion(slots)]).toEqual(['m1']);
    const monitor = {
      agentId: 'a',
      status: 'completed',
      startedAt: 1,
      completedAt: 3,
      model: 'codex',
      usageTotals: { totalTokens: 250, costUsd: 0.02 },
    };
    const firstA = slots.get('m1');
    const b = slots.get('m2');
    const newestA = slots.get('m3');
    if (firstA?.kind !== 'row' || b?.kind !== 'row' || newestA?.kind !== 'row')
      throw new Error('Expected A,B,A rows');
    expect(laneMetricsForRow(firstA.row, newest, monitor)).toBeNull();
    expect(laneMetricsForRow(b.row, newest, monitor)).toBeNull();
    expect(laneMetricsForRow(newestA.row, newest, monitor)).toBe(monitor);
    expect(
      laneMetricsForRow(newestA.row, newest, { ...monitor, startedAt: 4 }),
    ).toBeNull();
  });

  it('keeps a monitor snapshot when only streaming fields changed', () => {
    const a = {
      agentId: 'a',
      status: 'running',
      startedAt: 1,
      model: 'codex',
      usageTotals: { totalTokens: 2 },
    };
    expect(
      sameLaneMonitorSnapshot(a, { ...a, usageTotals: { totalTokens: 2 } }),
    ).toBe(true);
    expect(
      sameLaneMonitorSnapshot(a, { ...a, usageTotals: { totalTokens: 3 } }),
    ).toBe(false);
    expect(
      sameLaneMonitorSnapshot(a, {
        ...a,
        outputLostAfter: '2026-10-17T10:05:00.000Z',
      }),
    ).toBe(false);
  });

  it('leaves malformed peer text and a user-pasted envelope as normal bubbles', () => {
    const pasted = envelope('m2', 'a', 'report', false);
    const slots = groupLaneEvents(
      [
        envelope('m1'),
        pasted,
        envelope('m3'),
        createExecutionChatMessage({
          id: 'bad',
          role: 'user',
          timestamp: 4,
          inboundPeer: { label: '' },
          rawContent: '<agent-report>bad</agent-report>',
        }),
      ],
      new Set(),
    );
    expect(slots.has('m2')).toBe(false);
    expect(slots.has('bad')).toBe(false);
    expect(slots.get('m3')).toMatchObject({
      kind: 'row',
      row: { earlier: [{ messageId: 'm1' }], peerLabel: 'codex · Agent' },
    });
  });

  it('uses the neutral peer session label for a blank sender and carries attachments', () => {
    const message = {
      ...envelope('m1'),
      inboundPeer: { label: '  ' },
      files: ['/tmp/a.txt'],
      imageCount: 2,
    };
    expect(groupLaneEvents([message], new Set()).get('m1')).toMatchObject({
      kind: 'row',
      row: {
        peerLabel: 'peer session',
        events: [{ files: ['/tmp/a.txt'], imageCount: 2 }],
      },
    });
  });
});

/** The exact text `ParentNoticeGate.renderBatch` gives to the pump (see parent-notice-gate.spec.ts). */
const THREE_NOTICES = [
  'Notices while you were busy (3):',
  '',
  '--- Notice 1 of 3: codex · Child A ---',
  '<agent-report agent-id="c1" agent="Child A" cli="codex">',
  'First',
  '</agent-report>',
  '',
  '--- Notice 2 of 3: session · Child B ---',
  '<agent-report agent-id="c2" agent="Child B" cli="ptah-session">',
  'Second',
  '</agent-report>',
  '',
  '--- Notice 3 of 3: codex · Child A ---',
  '<agent-lane-completed agent-id="c1" agent="Child A" cli="codex" status="completed" verdict="delivered">',
  'Third',
  '</agent-lane-completed>',
].join('\n');
const ONE_NOTICE_WITH_CARRIED = [
  'Notices while you were busy (1):',
  '',
  '--- Notice 1 of 1: codex · Child A ---',
  '<agent-report agent-id="c1" agent="Child A" cli="codex">',
  'First',
  '</agent-report>',
  '',
  '--- Not new, written after the report ---',
  'Not new, written after the report (auth-fix): Paraphrased summary',
].join('\n');
const peerMessage = (
  id: string,
  rawContent: string,
  label = 'codex · Child A',
): ExecutionChatMessage =>
  createExecutionChatMessage({
    id,
    role: 'user',
    timestamp: 5,
    rawContent,
    inboundPeer: { label },
  });

describe('groupLaneEvents with a joined notice batch', () => {
  it('gives one lane event per part of a three-item batch in the original order', () => {
    const slots = groupLaneEvents(
      [peerMessage('j1', THREE_NOTICES)],
      new Set(['c2']),
    );
    expect([...slots.keys()]).toEqual(['j1']);
    const slot = slots.get('j1');
    expect(slot).toMatchObject({
      kind: 'joined',
      rows: [
        {
          rowKey: 'j1',
          agentId: 'c1',
          agent: 'Child A',
          cli: 'codex',
          peerLabel: 'codex · Child A',
          liveLane: false,
          events: [
            { kind: 'report', body: 'First', messageId: 'j1', timestamp: 5 },
          ],
          earlier: [],
        },
        {
          rowKey: 'j1-notice-2',
          agentId: 'c2',
          agent: 'Child B',
          cli: 'ptah-session',
          peerLabel: 'session · Child B',
          liveLane: true,
          events: [{ kind: 'report', body: 'Second' }],
        },
        {
          rowKey: 'j1-notice-3',
          agentId: 'c1',
          events: [{ kind: 'completed', body: 'Third', verdict: 'delivered' }],
          earlier: [{ body: 'First' }],
        },
      ],
    });
    expect(slot).not.toHaveProperty('carried');
    expect(newestLaneRowKeys(slots)).toEqual(
      new Map([
        ['c1', 'j1-notice-3'],
        ['c2', 'j1-notice-2'],
      ]),
    );
    expect([...laneRowsBeforeCompletion(slots)]).toEqual(['j1']);
  });

  it('keeps the carried note of a one-item batch as text', () => {
    expect(
      groupLaneEvents(
        [peerMessage('j1', ONE_NOTICE_WITH_CARRIED)],
        new Set(),
      ).get('j1'),
    ).toMatchObject({
      kind: 'joined',
      rows: [{ rowKey: 'j1', agentId: 'c1', events: [{ body: 'First' }] }],
      carried:
        'Not new, written after the report (auth-fix): Paraphrased summary',
    });
  });

  it('joins a batch to the contiguous row of the same lane and keeps the note in its own slot', () => {
    const slots = groupLaneEvents(
      [
        envelope('m1', 'c1'),
        peerMessage('j1', ONE_NOTICE_WITH_CARRIED),
        envelope('m2', 'c1', 'completed'),
      ],
      new Set(),
    );
    expect(slots.get('m1')).toMatchObject({
      kind: 'row',
      row: {
        events: [{ messageId: 'm1' }, { body: 'First', messageId: 'j1' }],
      },
    });
    expect(slots.get('j1')).toMatchObject({
      kind: 'joined',
      rows: [],
      carried: expect.stringContaining('Paraphrased summary'),
    });
    // The visible note ends the run: the later completion does not appear above it.
    expect(slots.get('m2')).toMatchObject({
      kind: 'row',
      row: { rowKey: 'm2' },
    });
  });

  it('gives each event of one message its own stable key', () => {
    const sameLane = THREE_NOTICES.replace(
      'agent-id="c2" agent="Child B" cli="ptah-session"',
      'agent-id="c1" agent="Child A" cli="codex"',
    );
    const keys = () => {
      const slot = groupLaneEvents(
        [peerMessage('j1', sameLane)],
        new Set(),
      ).get('j1');
      if (slot?.kind !== 'joined') throw new Error('Expected a joined slot');
      return slot.rows.map((row) => row.events.map((event) => event.key));
    };
    expect(keys()).toEqual([['j1', 'j1-notice-2', 'j1-notice-3']]);
    expect(keys()).toEqual(keys());
  });

  it('counts message attachments once', () => {
    const slot = groupLaneEvents(
      [
        {
          ...peerMessage('j1', THREE_NOTICES),
          files: ['/tmp/a.txt'],
          imageCount: 2,
        },
      ],
      new Set(),
    ).get('j1');
    if (slot?.kind !== 'joined') throw new Error('Expected a joined slot');
    expect(
      slot.rows
        .flatMap((row) => row.events)
        .map((event) => [event.files?.length ?? 0, event.imageCount ?? 0]),
    ).toEqual([
      [1, 2],
      [0, 0],
      [0, 0],
    ]);
  });

  it.each([
    ['a wrong count', THREE_NOTICES.replace('busy (3)', 'busy (4)')],
    ['a cut last part', THREE_NOTICES.replace('\n</agent-lane-completed>', '')],
    [
      'a part without an envelope',
      THREE_NOTICES.replace(
        /<agent-report agent-id="c2"[^>]*>\nSecond\n<\/agent-report>/,
        'Second',
      ),
    ],
    ['text after the last part', `${THREE_NOTICES}\n\nMore text`],
    ['only the header', 'Notices while you were busy (3):'],
  ])('leaves a wrapper with %s as a normal message', (_name, text) => {
    expect(text).not.toBe(THREE_NOTICES);
    expect(groupLaneEvents([peerMessage('j1', text)], new Set()).size).toBe(0);
  });

  it('leaves a batch that a user pasted as a normal message', () => {
    const { inboundPeer: _peer, ...pasted } = peerMessage('j1', THREE_NOTICES);
    expect(groupLaneEvents([pasted], new Set()).size).toBe(0);
  });

  it.each([
    ['three items', THREE_NOTICES],
    ['one item with a note', ONE_NOTICE_WITH_CARRIED],
  ])('gives the same rows live and after a history load: %s', (_name, text) => {
    // Live takes the label from the origin of the first notice (the same text the lane's envelope names);
    // history derives it from the first envelope.
    const first = parseJoinedLaneNotices(text)?.[0];
    if (!first) throw new Error('Expected a joined batch');
    const live = groupLaneEvents(
      [peerMessage('j1', text, laneEnvelopePeerLabel(first))],
      new Set(),
    );
    const replay = groupLaneEvents(
      [peerMessage('j1', text, laneEnvelopePeerLabel(first))],
      new Set(),
    );
    expect(live.size).toBe(1);
    expect(live).toEqual(replay);
  });
});

describe('staleLaneRows', () => {
  interface Facts {
    /** Producer completion time, in seconds after a fixed epoch. */
    at?: number;
    session?: string;
    /** Declared deliverables and what the disk check found. */
    checks?: [string, 'written' | 'missing' | 'empty' | 'stale', string[]?][];
    status?: string;
    /** Text appended to the body, as a lane's own quoted report would be. */
    quoted?: string;
    /** The peer label the message arrived with; the lane's own label when omitted. */
    sender?: string;
  }
  const isoAt = (at: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString();
  const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  /** A completion notice. Arrival order is the order of the list; the producer time is `facts.at`. */
  const finish = (id: string, agentId: string, verdict: string, facts: Facts = {}): ExecutionChatMessage => {
    const status = facts.status ?? (verdict === 'failed' ? 'failed' : 'completed');
    const tag = [
      `agent-id="${agentId}"`,
      `agent="Agent ${agentId}"`,
      'cli="codex"',
      `status="${status}"`,
      `verdict="${verdict}"`,
      ...(facts.session ? [`cli-session-id="${facts.session}"`] : []),
      ...(facts.at !== undefined ? [`completed-at="${isoAt(facts.at)}"`] : []),
      ...(facts.checks
        ? [
            `deliverable-checks="${attr(
              JSON.stringify(
                facts.checks.map(([declared, state, where]) => [
                  declared,
                  state,
                  where ?? [declared.startsWith('/') ? declared : `/ws/${declared}`],
                ]),
              ),
            )}"`,
          ]
        : []),
    ].join(' ');
    return createExecutionChatMessage({
      id,
      role: 'user',
      timestamp: Number(id.replace(/\D/g, '')) || 1,
      rawContent: `<agent-lane-completed ${tag}>Lane Agent ${agentId} finished: ${status} (exit code 0) after 10s.\nTask: Review\n${facts.quoted ?? ''}</agent-lane-completed>`,
      inboundPeer: { label: facts.sender ?? `codex · Agent ${agentId}` },
    });
  };
  const reply = (id: string) => assistant(id);
  const staleOf = (messages: readonly ExecutionChatMessage[]) =>
    Object.fromEntries(staleLaneRows(groupLaneEvents(messages, new Set())));

  it('keeps a failure red when nothing finished the work', () => {
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10, session: 's1' }),
        finish('m2', 'b', 'delivered', { at: 20, session: 's2' }),
      ]),
    ).toEqual({});
  });

  it('never matches a notice that lacks the host facts, in either role', () => {
    const failed = finish('m1', 'a', 'failed', { at: 10, session: 's1' });
    const delivered = finish('m3', 'a', 'delivered', { at: 20, session: 's1' });
    const legacyFailed = finish('m1', 'a', 'failed');
    const legacyDelivered = finish('m3', 'a', 'delivered');
    expect(staleOf([legacyFailed, reply('m2'), legacyDelivered])).toEqual({});
    expect(staleOf([failed, reply('m2'), legacyDelivered])).toEqual({});
    expect(staleOf([legacyFailed, reply('m2'), delivered])).toEqual({});
    // Control: with the facts on both sides the same shape is superseded.
    expect(staleOf([failed, reply('m2'), delivered])).toEqual({ m1: 'superseded' });
  });

  it('marks a failure superseded by a later run of the same lane', () => {
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10 }),
        reply('m2'),
        finish('m3', 'a', 'delivered', { at: 20 }),
      ]),
    ).toEqual({ m1: 'superseded' });
  });

  it('marks a failure superseded by a resume on the same CLI session, and only that session', () => {
    const failed = finish('m1', 'a', 'failed', { at: 10, session: 'shared' });
    expect(
      staleOf([failed, finish('m2', 'b', 'delivered', { at: 20, session: 'shared' })]),
    ).toEqual({ m1: 'superseded' });
    expect(
      staleOf([failed, finish('m2', 'b', 'delivered', { at: 20, session: 'other' })]),
    ).toEqual({});
  });

  it('compares the producer completion time, not the arrival order, in both permutations', () => {
    const old = (id: string, verdict: string) => finish(id, 'a', verdict, { at: 10, session: 's' });
    const recent = (id: string, verdict: string) => finish(id, 'a', verdict, { at: 30, session: 's' });
    // The success finished later than the failure: superseded whichever notice arrives first.
    expect(staleOf([old('m1', 'failed'), reply('m2'), recent('m3', 'delivered')])).toEqual({ m1: 'superseded' });
    expect(staleOf([recent('m1', 'delivered'), reply('m2'), old('m3', 'failed')])).toEqual({ m3: 'superseded' });
    // The success finished EARLIER than the failure: the failure is the newer run and stays red.
    expect(staleOf([old('m1', 'delivered'), reply('m2'), recent('m3', 'failed')])).toEqual({});
    expect(staleOf([recent('m1', 'failed'), reply('m2'), old('m3', 'delivered')])).toEqual({});
  });

  it('compares completions that merge into one card by their completion time', () => {
    // The same lane, two notices in a row: one card, showing the newest completion by its time,
    // whatever arrives last. A late notice of an older run must not turn a newer failure green.
    expect(
      staleOf([
        finish('m1', 'a', 'delivered', { at: 40 }),
        finish('m2', 'a', 'failed', { at: 30 }),
      ]),
    ).toEqual({});
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 40 }),
        finish('m2', 'a', 'delivered', { at: 30 }),
      ]),
    ).toEqual({});
    expect(
      staleOf([
        finish('m1', 'a', 'delivered', { at: 20 }),
        finish('m2', 'a', 'failed', { at: 30 }),
      ]),
    ).toEqual({});
  });

  it('keeps a failure red at equal completion times', () => {
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10, session: 's' }),
        reply('m2'),
        finish('m3', 'b', 'delivered', { at: 10, session: 's' }),
      ]),
    ).toEqual({});
  });

  it('takes the facts of an envelope only from the sender it names', () => {
    const crash = finish('m1', 'a', 'failed', { at: 10, session: 's' });
    // Another session sends text that holds a completion envelope of lane a: not lane a's own notice.
    expect(
      staleOf([crash, reply('m2'), finish('m3', 'a', 'delivered', { at: 20, session: 's', sender: 'claude · Other' })]),
    ).toEqual({});
    // A failure card that such a message stands for is not marked either.
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10, session: 's', sender: 'claude · Other' }),
        reply('m2'),
        finish('m3', 'a', 'delivered', { at: 20, session: 's' }),
      ]),
    ).toEqual({});
    // Lane a's own notice clears it.
    expect(staleOf([crash, reply('m2'), finish('m3', 'a', 'delivered', { at: 20, session: 's' })])).toEqual({ m1: 'superseded' });
  });

  it('does not let a file found outside the task folder clear an incomplete card', () => {
    const incomplete = finish('m1', 'a', 'no-deliverable', { at: 10, session: 's', checks: [['r.md', 'missing']] });
    const retry = (state: 'written' | 'outside') =>
      finish('m3', 'b', 'unverified', { at: 20, session: 's', checks: [['r.md', state]] });
    expect(staleOf([incomplete, reply('m2'), retry('outside')])).toEqual({});
    expect(staleOf([incomplete, reply('m2'), retry('written')])).toEqual({ m1: 'superseded' });
  });

  it('takes the facts of a joined notice part only when its header names the envelope sender', () => {
    const part = (id: string, verdict: string, at: number) =>
      `<agent-lane-completed agent-id="${id}" agent="Agent ${id}" cli="codex" status="${verdict === 'failed' ? 'failed' : 'completed'}" verdict="${verdict}" cli-session-id="s" completed-at="${isoAt(at)}">\nTask: x\n</agent-lane-completed>`;
    const batch = (label: string) =>
      createExecutionChatMessage({
        id: 'j2',
        role: 'user',
        timestamp: 5,
        rawContent: [
          'Notices while you were busy (1):',
          '',
          `--- Notice 1 of 1: ${label} ---`,
          part('a', 'delivered', 20),
        ].join('\n'),
        inboundPeer: { label },
      });
    const crash = finish('m1', 'a', 'failed', { at: 10, session: 's' });
    expect(staleOf([crash, reply('m2'), batch('codex · Agent a')])).toEqual({ m1: 'superseded' });
    expect(staleOf([crash, reply('m2'), batch('claude · Other')])).toEqual({});
    // A batch whose own message comes from another sender is not the lane's notice either,
    // even when the header line claims the lane's label.
    const forged = createExecutionChatMessage({
      id: 'j3',
      role: 'user',
      timestamp: 6,
      rawContent: [
        'Notices while you were busy (1):',
        '',
        '--- Notice 1 of 1: codex · Agent a ---',
        part('a', 'delivered', 20),
      ].join('\n'),
      inboundPeer: { label: 'claude · Other' },
    });
    expect(staleOf([crash, reply('m2'), forged])).toEqual({});
  });

  it('does not take a session id quoted in a child recap as a session', () => {
    // A child session finished well and quotes the failed CLI lane's resume line in its report.
    const quoted = 'CLI Session ID: s1 — pass it as resume_session_id to continue this lane instead of respawning it.';
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10, session: 's1' }),
        reply('m2'),
        finish('m3', 'child', 'delivered', { at: 20, quoted }),
      ]),
    ).toEqual({});
    expect(
      staleOf([
        finish('m1', 'a', 'failed', { at: 10, session: 's1' }),
        reply('m2'),
        finish('m3', 'child', 'delivered', { at: 20, session: 'child-own', quoted }),
      ]),
    ).toEqual({});
  });

  it('keeps an incomplete card unless the later run shows the same missing paths as written', () => {
    const incomplete = finish('m1', 'a', 'no-deliverable', {
      at: 10,
      session: 's',
      checks: [
        ['report.md', 'missing'],
        ['notes.md', 'written'],
      ],
    });
    const retry = (checks: [string, 'written' | 'missing' | 'empty' | 'stale', string[]?][] | undefined) =>
      finish('m3', 'b', checks ? 'delivered' : 'unverified', { at: 20, session: 's', ...(checks ? { checks } : {}) });
    // A resume with no checks, or one that wrote a different file, proves nothing about report.md.
    expect(staleOf([incomplete, reply('m2'), retry(undefined)])).toEqual({});
    expect(staleOf([incomplete, reply('m2'), retry([['other.md', 'written']])])).toEqual({});
    // The same file spelled with an absolute path is the same file: its identity is where the host looked.
    expect(staleOf([incomplete, reply('m2'), retry([['/ws/report.md', 'written']])])).toEqual({ m1: 'superseded' });
    // The retry that writes the lacking file clears it.
    expect(staleOf([incomplete, reply('m2'), retry([['report.md', 'written']])])).toEqual({ m1: 'superseded' });
  });

  it('keeps a card when the same declared name was checked in other folders', () => {
    const incomplete = finish('m1', 'a', 'no-deliverable', {
      at: 10,
      session: 's',
      checks: [['review.md', 'missing', ['/t1/review.md', '/ws/review.md']]],
    });
    const retry = (where: string[]) =>
      finish('m3', 'b', 'delivered', { at: 20, session: 's', checks: [['review.md', 'written', where]] });
    // A resume with another task folder or another working directory wrote another file.
    expect(staleOf([incomplete, reply('m2'), retry(['/t2/review.md', '/ws/review.md'])])).toEqual({});
    expect(staleOf([incomplete, reply('m2'), retry(['/t1/review.md', '/other/review.md'])])).toEqual({});
    expect(staleOf([incomplete, reply('m2'), retry(['/t1/review.md', '/ws/review.md'])])).toEqual({ m1: 'superseded' });
  });

  it('does not join two candidate lists into one identity through a newline in a path', () => {
    const incomplete = finish('m1', 'a', 'no-deliverable', {
      at: 10,
      session: 's',
      checks: [['x', 'missing', ['/x', '/y']]],
    });
    const retry = finish('m3', 'b', 'delivered', {
      at: 20,
      session: 's',
      checks: [['x', 'written', ['/x\n/y']]],
    });
    expect(staleOf([incomplete, reply('m2'), retry])).toEqual({});
  });

  it('needs every lacking path of an incomplete card written, not one of them', () => {
    const incomplete = finish('m1', 'a', 'no-deliverable', {
      at: 10,
      session: 's',
      checks: [
        ['a.md', 'missing'],
        ['b.md', 'empty'],
      ],
    });
    const retry = (checks: [string, 'written'][]) =>
      finish('m3', 'b', 'delivered', { at: 20, session: 's', checks });
    expect(staleOf([incomplete, reply('m2'), retry([['a.md', 'written']])])).toEqual({});
    expect(staleOf([incomplete, reply('m2'), retry([['a.md', 'written'], ['b.md', 'written']])])).toEqual({ m1: 'superseded' });
  });

  it('keeps a crash that lacked a file until a later run wrote that file', () => {
    for (const verdict of ['failed', 'timeout'] as const) {
      const crash = finish('m1', 'a', 'failed', {
        at: 10,
        session: 's',
        status: verdict,
        checks: [['report.md', 'missing']],
      });
      expect(staleOf([crash, reply('m2'), finish('m3', 'b', 'unverified', { at: 20, session: 's' })])).toEqual({});
      expect(
        staleOf([crash, reply('m2'), finish('m3', 'b', 'delivered', { at: 20, session: 's', checks: [['other.md', 'written']] })]),
      ).toEqual({});
      expect(
        staleOf([crash, reply('m2'), finish('m3', 'b', 'delivered', { at: 20, session: 's', checks: [['report.md', 'written']] })]),
      ).toEqual({ m1: 'superseded' });
    }
  });

  it('accepts a finish only when its tag says completed with a known good verdict', () => {
    const crash = finish('m1', 'a', 'failed', { at: 10, session: 's' });
    expect(staleOf([crash, reply('m2'), finish('m3', 'b', '', { at: 20, session: 's' })])).toEqual({});
    expect(staleOf([crash, reply('m2'), finish('m3', 'b', 'mystery', { at: 20, session: 's' })])).toEqual({});
    expect(staleOf([crash, reply('m2'), finish('m3', 'b', 'delivered', { at: 20, session: 's', status: 'weird' })])).toEqual({});
  });

  it('keeps an incomplete card that has no per-path facts', () => {
    expect(
      staleOf([
        finish('m1', 'a', 'no-deliverable', { at: 10, session: 's' }),
        reply('m2'),
        finish('m3', 'b', 'delivered', { at: 20, session: 's', checks: [['report.md', 'written']] }),
      ]),
    ).toEqual({});
  });

  it('treats an empty or stale path like a missing one', () => {
    for (const state of ['empty', 'stale'] as const) {
      expect(
        staleOf([
          finish('m1', 'a', 'no-deliverable', { at: 10, session: 's', checks: [['report.md', state]] }),
          reply('m2'),
          finish('m3', 'b', 'delivered', { at: 20, session: 's', checks: [['report.md', 'written']] }),
        ]),
      ).toEqual({ m1: 'superseded' });
    }
  });

  it('lets an unverified resume clear a crash, but not a stop, a handoff or another failure', () => {
    const crash = finish('m1', 'a', 'failed', { at: 10, session: 's' });
    expect(staleOf([crash, reply('m2'), finish('m3', 'b', 'unverified', { at: 20, session: 's' })])).toEqual({ m1: 'superseded' });
    for (const later of [
      finish('m3', 'b', 'stopped', { at: 20, session: 's', status: 'stopped' }),
      finish('m3', 'b', 'unverified', { at: 20, session: 's', status: 'handed-off' }),
      finish('m3', 'b', 'failed', { at: 20, session: 's' }),
    ]) {
      expect(staleOf([crash, reply('m2'), later])).toEqual({});
    }
  });

  it('never marks a stop or a delivered card', () => {
    expect(
      staleOf([
        finish('m1', 'a', 'stopped', { at: 10, session: 's', status: 'stopped' }),
        reply('m2'),
        finish('m3', 'b', 'delivered', { at: 20, session: 's' }),
      ]),
    ).toEqual({});
  });
});
