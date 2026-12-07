import type { CliOutputSegment } from '@ptah-extension/shared';
import { LaneToolCallCounter } from './lane-tool-call-counter';

function call(
  toolName: string,
  extra: Partial<CliOutputSegment> = {},
): CliOutputSegment {
  return { type: 'tool-call', content: '', toolName, ...extra };
}

const command = (id: string | undefined, line = `ls ${id}`) =>
  ({
    type: 'command',
    content: '',
    toolName: line,
    ...(id !== undefined ? { toolCallId: id } : {}),
  }) as CliOutputSegment;

function feed(counter: LaneToolCallCounter, segments: readonly CliOutputSegment[]): void {
  for (const segment of segments) counter.observe(segment);
}

describe('LaneToolCallCounter', () => {
  it('counts every tool call, identical or not', () => {
    const counter = new LaneToolCallCounter();
    feed(
      counter,
      Array.from({ length: 200 }, () =>
        call('glob', { toolInput: { pattern: '**/*.ts' } }),
      ),
    );
    feed(
      counter,
      Array.from({ length: 50 }, (_, i) => call('read', { toolInput: { path: `f${i}` } })),
    );
    expect(counter.toolCallCount).toBe(250);
  });

  it('counts file-edit calls', () => {
    const counter = new LaneToolCallCounter();
    feed(
      counter,
      Array.from({ length: 30 }, () => call('Edit', { toolInput: { file_path: 'same.ts' } })),
    );
    expect(counter.toolCallCount).toBe(30);
  });

  it('ignores segments that are not tool calls', () => {
    const counter = new LaneToolCallCounter();
    feed(counter, [
      { type: 'text', content: 'hi' },
      { type: 'tool-result', content: 'ok', toolName: 'read' },
      { type: 'thinking', content: '...' },
    ]);
    expect(counter.toolCallCount).toBe(0);
  });

  it('reset() clears the count', () => {
    const counter = new LaneToolCallCounter();
    feed(counter, [call('a'), call('b'), call('c')]);
    counter.reset();
    expect(counter.toolCallCount).toBe(0);
    counter.observe(call('a'));
    expect(counter.toolCallCount).toBe(1);
  });

  describe('command segments (OpenCode shell calls)', () => {
    it('counts command segments with distinct ids', () => {
      const counter = new LaneToolCallCounter();
      feed(counter, Array.from({ length: 80 }, (_, i) => command(`c${i}`)));
      expect(counter.toolCallCount).toBe(80);
    });

    it('a tool-call plus a command with the same id counts once', () => {
      const counter = new LaneToolCallCounter();
      counter.observe(call('shell', { toolCallId: 'x1' }));
      counter.observe(command('x1'));
      expect(counter.toolCallCount).toBe(1);
    });

    it('ignores a command without a toolCallId and a repeated id', () => {
      const counter = new LaneToolCallCounter();
      counter.observe(command(undefined));
      counter.observe(command('y1'));
      counter.observe(command('y1'));
      expect(counter.toolCallCount).toBe(1);
    });

    it('reset() clears the counted ids', () => {
      const counter = new LaneToolCallCounter();
      counter.observe(command('z1'));
      counter.reset();
      counter.observe(command('z1'));
      expect(counter.toolCallCount).toBe(1);
    });

    it('drops the oldest remembered id past 512 ids', () => {
      const counter = new LaneToolCallCounter();
      feed(counter, Array.from({ length: 513 }, (_, i) => command(`id${i}`)));
      expect(counter.toolCallCount).toBe(513);
      // id0 was evicted, so it counts again; id512 is still remembered.
      counter.observe(command('id0'));
      counter.observe(command('id512'));
      expect(counter.toolCallCount).toBe(514);
    });
  });
});
