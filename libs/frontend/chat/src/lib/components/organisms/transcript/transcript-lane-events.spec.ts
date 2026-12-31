import {
  createExecutionChatMessage,
  laneEnvelopePeerLabel,
  parseJoinedLaneNotices,
  type ExecutionChatMessage,
  type ExecutionNode,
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
// A model reply carries an execution tree; a local notice does not.
const replyTree = { id: 'tree' } as unknown as ExecutionNode;
const assistant = (id: string): ExecutionChatMessage =>
  createExecutionChatMessage({ id, role: 'assistant', timestamp: 10, streamingState: replyTree });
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
    // Live takes the label from the origin of the first notice; history derives it from the first envelope.
    const first = parseJoinedLaneNotices(text)?.[0];
    if (!first) throw new Error('Expected a joined batch');
    const live = groupLaneEvents(
      [peerMessage('j1', text, 'Child A lane')],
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
  const completion = (
    id: string,
    agentId: string,
    verdict: string,
    task: string,
    status = verdict === 'failed' ? 'failed' : 'completed',
    session = `session-${agentId}`,
    duration = '10s',
  ): ExecutionChatMessage =>
    createExecutionChatMessage({
      id,
      role: 'user',
      // m2 lands at 200 s, m4 at 400 s, so a 10 s lane that ends at m4 started after m2 ended.
      timestamp: (Number(id.replace(/\D/g, '')) || 1) * 100_000,
      rawContent: `<agent-lane-completed agent-id="${agentId}" agent="Agent ${agentId}" cli="codex" status="${status}" verdict="${verdict}">Lane Agent ${agentId} finished: ${status} (exit code 0) after ${duration}.\nTask: ${task}\nCLI Session ID: ${session} — pass it as resume_session_id to continue this lane instead of respawning it.</agent-lane-completed>`,
      inboundPeer: { label: 'codex · Agent' },
    });
  const userPrompt = (id: string): ExecutionChatMessage =>
    createExecutionChatMessage({ id, role: 'user', timestamp: Number(id.replace(/\D/g, '')) || 1, rawContent: 'Go on' });
  /** `streaming` lists assistant ids that are not settled yet; every other message is. */
  const staleOf = (messages: readonly ExecutionChatMessage[], streaming: readonly string[] = []) =>
    Object.fromEntries(
      staleLaneRows(
        messages,
        groupLaneEvents(messages, new Set()),
        new Set(messages.map((message) => message.id).filter((id) => !streaming.includes(id))),
      ),
    );

  it('keeps a failure of the current turn that nothing finished afterwards', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        completion('m3', 'b', 'no-deliverable', 'Review G9'),
      ]),
    ).toEqual({});
  });

  it('keeps a failure red when a later notice shares only the task line', () => {
    // Even a notice that arrives long after the failure says nothing about when its lane ran:
    // b may have run in parallel and been replayed late, so only a lane or session match counts.
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        completion('m3', 'b', 'delivered', '  review g4 ', 'completed', 'session-b', '5s'),
      ]),
    ).toEqual({});
  });

  it('marks a failure superseded when a later lane resumed the same CLI session', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'no-deliverable', 'Review G4', 'completed', 'shared'),
        completion('m3', 'b', 'delivered', 'Continue', 'completed', 'shared'),
      ]),
    ).toEqual({ m2: 'superseded' });
  });

  it('marks a failure superseded when the same lane finished later', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        assistant('reply'),
        completion('m3', 'a', 'delivered', 'Review G4'),
      ]),
    ).toEqual({ m2: 'superseded' });
  });

  it('does not let an earlier finish or another task supersede a later failure', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'delivered', 'Review G4'),
        completion('m3', 'b', 'failed', 'Review G4'),
        completion('m4', 'c', 'delivered', 'Review G9'),
      ]),
    ).toEqual({});
  });

  it('does not count a failed or stopped later lane as finishing the work', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        completion('m3', 'b', 'failed', 'Review G4'),
        completion('m4', 'c', 'stopped', 'Review G4', 'stopped'),
      ]),
    ).toEqual({});
  });

  it('does not match on a truncated or missing task headline either', () => {
    const long = `${'Review the whole change set and report. '.repeat(3).slice(0, 120)}…`;
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', long),
        completion('m3', 'b', 'failed', '(no task headline)'),
        completion('m4', 'c', 'delivered', long),
        completion('m5', 'd', 'delivered', '(no task headline)'),
      ]),
    ).toEqual({});
  });

  it('does not count a handed-off child session as finishing the work', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4', 'failed', 'shared'),
        completion('m3', 'b', 'unverified', 'Review G4', 'handed-off', 'shared'),
      ]),
    ).toEqual({});
  });

  it('marks failures of a finished turn once a later user message begins another turn', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        completion('m3', 'b', 'delivered', 'Review G9'),
        userPrompt('m4'),
        assistant('reply4'),
        completion('m5', 'c', 'failed', 'Review G12'),
      ]),
    ).toEqual({ m2: 'earlier-turn' });
  });

  it('calls no failure history while the reply to it streams, in either transcript order', () => {
    // A queued prompt sorts before the streaming reply to the failure: [N, P, R]; once the
    // reply settles the order is [N, R, P]. Neither order may flip the card.
    const queued = [
      userPrompt('m1'),
      assistant('reply1'),
      completion('m2', 'a', 'failed', 'Review G4'),
      userPrompt('m3'),
      assistant('reply3'),
    ];
    expect(staleOf(queued, ['reply3'])).toEqual({});
    const settled = [
      userPrompt('m1'),
      assistant('reply1'),
      completion('m2', 'a', 'failed', 'Review G4'),
      assistant('reply3'),
      userPrompt('m3'),
    ];
    expect(staleOf(settled)).toEqual({});
  });

  it('does not take a local notice for a reply that started a turn', () => {
    // A failed send appends an assistant bubble with no execution tree after the prompt.
    const notice = createExecutionChatMessage({
      id: 'local1',
      role: 'assistant',
      timestamp: 9,
      rawContent: 'Message delivery failed.',
    });
    expect(
      staleOf([
        userPrompt('m1'),
        assistant('reply1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        userPrompt('m3'),
        notice,
      ]),
    ).toEqual({});
  });

  it('does not count a prompt that only got a local notice as a started turn', () => {
    const notice = createExecutionChatMessage({
      id: 'local1',
      role: 'assistant',
      timestamp: 9,
      rawContent: 'The /cost command is not available here.',
    });
    // The reply after the notice answers the failure itself, not the blocked command.
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        userPrompt('m3'),
        notice,
        assistant('reply1'),
      ]),
    ).toEqual({});
  });

  it('does not take an interrupted local notice for a reply', () => {
    const interruptedNotice = createExecutionChatMessage({
      id: 'local2',
      role: 'assistant',
      timestamp: 9,
      rawContent: 'Message delivery failed.',
      isInterrupted: true,
    });
    expect(
      staleOf([
        userPrompt('m1'),
        assistant('reply1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        userPrompt('m3'),
        interruptedNotice,
      ]),
    ).toEqual({});
  });

  it('keeps an old failure neutral while a later turn streams', () => {
    expect(
      staleOf(
        [
          userPrompt('m1'),
          completion('m2', 'a', 'failed', 'Review G4'),
          userPrompt('m3'),
          assistant('reply3'),
          userPrompt('m4'),
          assistant('reply4'),
        ],
        ['reply4'],
      ),
    ).toEqual({ m2: 'earlier-turn' });
  });

  it('does not end the turn of a failure for a prompt that is still queued behind it', () => {
    // A notice is placed BEFORE a queued prompt, and that prompt has not started a turn.
    expect(
      staleOf([
        userPrompt('m1'),
        assistant('reply1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        userPrompt('m3'),
      ]),
    ).toEqual({});
  });

  it('does not count the compaction continuation summary as a new turn', () => {
    const summary = createExecutionChatMessage({
      id: 'm3',
      role: 'user',
      timestamp: 3,
      rawContent: 'This session is being continued from a previous conversation that ran out of context.',
    });
    expect(
      staleOf([
        userPrompt('m1'),
        assistant('reply1'),
        completion('m2', 'a', 'failed', 'Review G4'),
        summary,
        assistant('reply3'),
      ]),
    ).toEqual({});
  });

  it('keeps an incomplete card current when the resume is unverified, and clears it when delivered', () => {
    const base = [
      userPrompt('m1'),
      completion('m2', 'a', 'no-deliverable', 'Review G4', 'completed', 'shared'),
    ];
    expect(
      staleOf([...base, completion('m3', 'b', 'unverified', 'Continue', 'completed', 'shared')]),
    ).toEqual({});
    expect(
      staleOf([...base, completion('m3', 'b', 'delivered', 'Continue', 'completed', 'shared')]),
    ).toEqual({ m2: 'superseded' });
  });

  it('lets an unverified resume clear a crash', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'failed', 'Review G4', 'failed', 'shared'),
        completion('m3', 'b', 'unverified', 'Continue', 'completed', 'shared'),
      ]),
    ).toEqual({ m2: 'superseded' });
  });

  it('never marks a stop or a delivered lane', () => {
    expect(
      staleOf([
        userPrompt('m1'),
        completion('m2', 'a', 'stopped', 'Review G4', 'stopped'),
        completion('m3', 'b', 'delivered', 'Review G9'),
        userPrompt('m4'),
      ]),
    ).toEqual({});
  });
});
