import 'reflect-metadata';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import {
  PROVIDER_HISTORY_GAP,
  projectProviderSessionCarryOverTranscript,
} from './provider-session-carry-over-projector';

type Event = Record<string, unknown>;
const user = (id: string, text: string, extra: Event = {}): Event[] => [
  { eventType: 'message_start', messageId: id, role: 'user', ...extra },
  { eventType: 'text_delta', messageId: id, blockIndex: 0, delta: text },
  { eventType: 'message_complete', messageId: id },
];
const start = (id: string): Event => ({
  eventType: 'message_start', messageId: id, role: 'assistant',
});
const text = (id: string, delta: string, blockIndex = 0): Event => ({
  eventType: 'text_delta', messageId: id, blockIndex, delta,
});
const tool = (id: string, toolCallId: string, toolName: string, extra: Event = {}): Event => ({
  eventType: 'tool_start', messageId: id, toolCallId, toolName, ...extra,
});

const project = (events: Event[], maxChars = 10_000) =>
  projectProviderSessionCarryOverTranscript(
    events as unknown as FlatStreamEventUnion[],
    maxChars,
  );
const turn = (role: 'user' | 'assistant', value: string) => ({
  role, text: value, compactionSummary: false,
});

describe('projectProviderSessionCarryOverTranscript', () => {
  it('joins the chunks of a block and carries prose and tool names only', () => {
    const result = project([
      ...user('s:replay:1:user:u', 'Fix the parser', { imageCount: 2 }),
      start('a'),
      { eventType: 'thinking_delta', messageId: 'a', blockIndex: 0, delta: 'SECRET-THOUGHT' },
      text('a', 'Look'),
      text('a', 'ing.'),
      tool('a', 't1', 'Bash', { toolInput: { command: 'SECRET-INPUT' } }),
      tool('a', 't1', 'Bash', { toolInput: { command: 'SECRET-INPUT' } }),
      { eventType: 'tool_result', messageId: 'a', toolCallId: 't1', output: 'SECRET-OUTPUT' },
      text('a', 'Done.', 1),
      { eventType: 'message_complete', messageId: 'a' },
    ]);
    expect(result).toEqual({
      turns: [
        turn('user', '[image omitted]\n\nFix the parser'),
        turn('assistant', 'Looking.\n\n[tool: Bash]\n\nDone.'),
      ],
      windowCoversWholeHistory: true,
      startsAtCompactionSummary: false,
    });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('skips subagent messages', () => {
    const nested = { parentToolUseId: 't1' };
    expect(project([
      ...user('u', 'Go'),
      start('a'),
      tool('a', 't1', 'Agent'),
      { ...start('child'), ...nested },
      { ...text('child', 'child prose'), ...nested },
      tool('child', 't2', 'Read', nested),
      text('a', 'Finished.'),
    ]).turns).toEqual([turn('user', 'Go'), turn('assistant', '[tool: Agent]\n\nFinished.')]);
  });

  it('ignores unknown and compaction events and keeps the prose on both sides', () => {
    const result = project([
      ...user('u', 'Go'),
      start('a'),
      text('a', 'Before.'),
      { eventType: 'compaction_start', messageId: 'c', trigger: 'auto' },
      { eventType: 'compaction_complete', messageId: 'c' },
      { eventType: 'event_from_a_newer_version', payload: { nested: true } },
      text('a', 'After.', 1),
    ]);
    expect(result.turns).toEqual([turn('user', 'Go'), turn('assistant', 'Before.\n\nAfter.')]);
    expect(result.windowCoversWholeHistory).toBe(true);
  });

  it('keeps a steered user message at its place inside an assistant message', () => {
    expect(project([
      ...user('u', 'Go'),
      start('a'),
      text('a', 'One'),
      ...user('u2', 'Faster'),
      text('a', 'Two'),
    ]).turns.map((entry) => entry.text)).toEqual(['Go', 'One', 'Faster', 'Two']);
  });

  it.each([
    ['a Pi replay with its omission notice', [
      start('pi/omitted'),
      text('pi/omitted', 'Earlier messages were omitted from this view.'),
      ...user('u', 'Later'),
    ], ['Later']],
    ['a Pi replay with a damaged last entry', [
      ...user('u', 'Later'),
      start('pi/damaged'),
      text('pi/damaged', 'The last saved entry was damaged and is not shown.'),
    ], ['Later']],
    ['an ACP replay that lost its first turns', user('s:replay:4:user:u', 'Later'), ['Later']],
    ['a replay that lost the start of a message', [
      ...user('u', 'Go'), text('lost', 'Orphan'), ...user('u2', 'Later'),
    ], ['Go\n\nLater']],
    ['a replay that starts with the assistant', [start('a'), text('a', 'Reply')], ['Reply']],
  ])('%s is not the whole history', (_label, events, texts) => {
    const result = project(events);
    expect(result.windowCoversWholeHistory).toBe(false);
    expect(result.turns.map((entry) => entry.text)).toEqual(texts);
  });

  const gapId = 'provider-history-gap:s';
  it.each([
    ['a gap message, by its id', [start(gapId), text(gapId, 'any wording'), { eventType: 'message_complete', messageId: gapId }]],
    ['a cut delta, by its id', [{ ...text('u1', 'any wording'), id: 'e1:truncated' }]],
    ['a delta that is only the marker text', [text('u1', PROVIDER_HISTORY_GAP.text)]],
  ])('drops %s, keeps its sides apart and is not the whole history', (_label, gap) => {
    expect(project([...user('u1', 'First'), ...gap, ...user('u2', 'Newest')])).toEqual({
      turns: [turn('user', 'First'), turn('user', 'Newest')],
      windowCoversWholeHistory: false,
      startsAtCompactionSummary: false,
    });
  });

  it('a gap as the first message leaves an incomplete history without it', () => {
    const gap = [
      { ...start(gapId), id: `${gapId}:start` },
      { ...text(gapId, PROVIDER_HISTORY_GAP.text), id: `${gapId}:text` },
      { eventType: 'message_complete', messageId: gapId, id: `${gapId}:complete` },
    ];
    expect(project([...gap, ...user('u5', 'Newest'), start('a'), text('a', 'Done.')])).toEqual({
      turns: [turn('user', 'Newest'), turn('assistant', 'Done.')],
      windowCoversWholeHistory: false,
      startsAtCompactionSummary: false,
    });
  });

  it('keeps an answer that quotes the marker text', () => {
    const quote = `It prints "${PROVIDER_HISTORY_GAP.text}".`;
    expect(project([...user('u', 'Why?'), start('a'), text('a', quote)])).toMatchObject({
      turns: [turn('user', 'Why?'), turn('assistant', quote)],
      windowCoversWholeHistory: true,
    });
  });

  it('keeps the newest turns inside the character bound', () => {
    const events = [...user('u1', 'a'.repeat(50)), ...user('u2', 'b'), start('a'), text('a', 'c'.repeat(40))];
    expect(project(events, 45)).toEqual({
      turns: [turn('assistant', 'c'.repeat(40))],
      windowCoversWholeHistory: false,
      startsAtCompactionSummary: false,
    });
    // One long word: its start may be the end of a secret, so half of it stays.
    expect(project(events, 10).turns).toEqual([turn('assistant', 'c'.repeat(5))]);
  });

  it.each([
    ['a line break after the cut', 'password=hunter2-secret\nKept line.\nLast line.', 34, 'Kept line.\nLast line.'],
    ['no line break', `password = hunter2-secret ${'word '.repeat(200)}end`, 1_010, undefined],
  ])('a cut inside a secret drops the rest of it: %s', (_label, long, room, kept) => {
    const [entry] = project(user('u', `${'x'.repeat(2_000)} ${long}`), room).turns;
    expect(entry.text).not.toMatch(/secret|hunter2/);
    expect(entry.text.length).toBeGreaterThan(room / 2);
    if (kept) expect(entry.text).toBe(kept);
    else expect(entry.text).toMatch(/^word .*word end$/);
  });

  it('projects an empty replay to no turns', () => {
    expect(project([]).turns).toEqual([]);
  });
});
