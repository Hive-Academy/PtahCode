import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import { createRemoteTranscriptProject } from '../utils/remote-transcript';
import { baseline, chunk, textDelta } from './testing/machines-fixtures';

function owner(ownerId: string, machineId = 'm1') {
  return {
    ownerId,
    revision: 1,
    target: {
      kind: 'remote',
      location: { machineId, workerId: 'worker', workspaceId: 'workspace' },
      binding: { phase: 'bound', sessionId: 's1' },
    },
  } as const;
}

const base = { messageId: 'msg', timestamp: 1, toolCallId: 'call' };
const events: readonly FlatStreamEventUnion[] = [
  {
    ...base,
    id: 'start',
    eventType: 'tool_start',
    toolName: 'Read',
    isTaskTool: false,
    toolInput: { file_path: '/worker/file' },
  },
  {
    ...base,
    id: 'result',
    eventType: 'tool_result',
    output: 'contents',
    isError: false,
  },
  {
    ...base,
    id: 'error',
    toolCallId: 'other-call',
    eventType: 'tool_result',
    output: 'denied',
    isError: true,
  },
  { ...base, id: 'agent', eventType: 'agent_start', agentType: 'reviewer' },
  {
    ...base,
    id: 'done',
    eventType: 'agent_completed',
    parentToolUseId: 'call',
    taskId: 'task',
    status: 'completed',
    summary: 'reviewed',
    outputFile: '/worker/result',
  },
  {
    ...base,
    id: 'usage',
    eventType: 'message_complete',
    tokenUsage: { input: 4, output: 2 },
  },
];

describe('remote transcript projection', () => {
  const tab = owner('tab');
  it('produces identical rows from history and overlapping live deliveries, including a gap', () => {
    const live = createRemoteTranscriptProject(tab);
    const history = createRemoteTranscriptProject(tab)(
      tab,
      baseline(20, events),
    );
    expect(history.map((row) => [row.kind, row.safeText])).toEqual([
      ['tool_start', 'Read\n{"file_path":"/worker/file"}'],
      ['tool_result', 'contents'],
      ['tool_error', 'denied'],
      ['agent_start', 'reviewer'],
      ['agent_completed', 'completed reviewed'],
      ['usage', '4 input tokens, 2 output tokens'],
    ]);
    expect(live(tab, chunk(2, events[1]))).toEqual([]);
    for (const [index, event] of events.entries())
      live(tab, chunk(index + 1, event));
    expect(live(tab, chunk(1, events[0]))).toEqual(history);
  });

  it('keeps same-session views independent and rejects stale owners and other machines', () => {
    const other = owner('other', 'm2');
    const first = createRemoteTranscriptProject(tab);
    const second = createRemoteTranscriptProject(other);
    const a = chunk(1, textDelta('id', 'msg', 'one', 'stream'));
    const b = {
      ...chunk(1, textDelta('id', 'msg', 'two', 'stream')),
      machineId: 'm2',
    };
    expect(first(tab, a)[0].safeText).toBe('one');
    expect(second(other, a)).toEqual([]);
    expect(second(other, b)[0].safeText).toBe('two');
    expect(first(other, b)).toEqual([]);
    expect(first({ ...tab, revision: 2 }, a)).toEqual([]);
    expect(first(tab, b)[0].safeText).toBe('one');
    expect(
      createRemoteTranscriptProject(owner('second-view'))(
        owner('second-view'),
        b,
      ),
    ).toEqual([]);
  });

  it('isolates two views of the same machine and session during interleaved replay', () => {
    const sibling = owner('split-view');
    const first = createRemoteTranscriptProject(tab);
    const second = createRemoteTranscriptProject(sibling);
    const head = chunk(1, textDelta('one', 'msg', 'first', 'stream'));
    const tail = chunk(2, textDelta('two', 'msg', ' second', 'stream'));
    expect(first(tab, tail)).toEqual([]);
    expect(second(sibling, head)[0].safeText).toBe('first');
    expect(first(tab, head)[0].safeText).toBe('first second');
    expect(second(sibling, head)[0].safeText).toBe('first');
  });

  it('keeps hostile markup, links, and paths in a text-only field', () => {
    const text =
      '<script>alert(1)</script> [open](javascript:bad) ![image](https://example.invalid/i) /etc/passwd';
    const project = createRemoteTranscriptProject(tab);
    const event = chunk(1, textDelta('id', 'msg', text, 'stream'));
    expect(project(tab, event)).toEqual([
      { eventId: 'text:msg:0', kind: 'text_delta', safeText: text },
    ]);
    expect(project(tab, event)[0].safeText).toBe(text);
  });

  it('ignores invalid records without reading accessor values or losing prior rows', () => {
    const project = createRemoteTranscriptProject(tab);
    const good = chunk(1, textDelta('id', 'msg', 'kept', 'stream'));
    const before = project(tab, good);
    const read = jest.fn(() => 'bad');
    const accessor = Object.defineProperty({}, 'delta', {
      get: read,
      enumerable: true,
    });
    const unusable = Proxy.revocable({}, {});
    unusable.revoke();
    for (const invalid of [
      unusable.proxy,
      null,
      [],
      {},
      { ...good, seq: NaN },
      { ...good, sessionId: 'other' },
      { ...good, seq: 2, payload: { event: accessor } },
      { ...good, seq: 2, payload: { event: { ...events[0], toolName: 1 } } },
    ]) {
      expect(project(tab, invalid)).toBe(before);
    }
    expect(read).not.toHaveBeenCalled();
  });
});
