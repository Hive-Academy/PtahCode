import type { CliOutputSegment } from '@ptah-extension/shared';
import { shareToolText } from './agent-tool-text';

const base = { id: 'e', messageId: 'm', timestamp: 1, toolCallId: 't' };
const large = 'x'.repeat(4096);
const decode = (text: string): string =>
  JSON.parse(JSON.stringify(text)) as string;
const result = (output: unknown, toolCallId = 't') =>
  ({
    ...base,
    toolCallId,
    eventType: 'tool_result',
    output,
    isError: false,
  }) as const;
const start = (toolInput: Record<string, unknown>) =>
  ({
    ...base,
    eventType: 'tool_start',
    toolName: 'Edit',
    toolInput,
    isTaskTool: false,
  }) as const;
const call = (toolInput: Record<string, unknown>): CliOutputSegment =>
  Object.freeze({ type: 'tool-call', toolCallId: 't', content: '', toolInput });

describe('shareToolText', () => {
  it.each(['command', 'tool-result-error', 'tool-result'] as const)(
    'shares the full %s at 4096 characters without mutating either source',
    (type) => {
      const segment = Object.freeze({
        type,
        toolCallId: 't',
        content: decode(large),
      });
      const other = call({});
      const segments = [segment, other];
      const event = Object.freeze(result(large));
      const next = shareToolText(segments, [event]);
      expect(next).not.toBe(segments);
      expect(next[0]).not.toBe(segment);
      expect(next[0].content).toBe(event.output);
      expect(next[1]).toBe(other);
      expect(segments[0]).toBe(segment);
    },
  );

  it('preserves identity for short, different, structured and null output', () => {
    const short = large.slice(1);
    const segments: CliOutputSegment[] = [
      { type: 'command', toolCallId: 't', content: decode(short) },
      { type: 'tool-result-error', toolCallId: 't', content: decode(large) },
    ];
    for (const value of [short, large + '!', { large }, null]) {
      expect(shareToolText(segments, [result(value)])).toBe(segments);
    }
  });

  it('skips unmatched scans and ignores empty call ids', () => {
    const segments = [call({ content: large })];
    const entries = jest.spyOn(segments, 'entries');
    const events = [result(large, 'other')];
    expect(shareToolText(segments, events, segments, [])).toBe(segments);
    expect(entries).not.toHaveBeenCalled();
    const scan = jest.spyOn(events, Symbol.iterator);
    expect(shareToolText(segments, events, [], [result(large, '')])).toBe(
      segments,
    );
    expect(scan).not.toHaveBeenCalled();
  });

  it.each(['segment', 'event'])(
    'matches Edit fields when the %s arrives last',
    (last) => {
      const input = Object.freeze({
        old_string: decode(large),
        new_string: decode(large + '!'),
        content: 'preview',
      });
      const segments = [call(input)];
      const source = Object.freeze({
        old_string: large,
        new_string: large + '!',
        content: large,
      });
      const events = [start(source)];
      const next = shareToolText(
        segments,
        events,
        last === 'segment' ? segments : [],
        last === 'event' ? events : [],
      );
      expect(next[0].toolInput).not.toBe(input);
      expect(next[0].toolInput?.['old_string']).toBe(source.old_string);
      expect(next[0].toolInput?.['new_string']).toBe(source.new_string);
      expect(next[0].toolInput?.['content']).toBe('preview');
      expect(segments[0].toolInput).toBe(input);
    },
  );

  it('only maps Content to a single matching normalized diff', () => {
    const segments = [call({ Content: decode(large) })];
    const change = { diff: large };
    expect(
      shareToolText(segments, [start({ changes: [change, change] })]),
    ).toBe(segments);
    const next = shareToolText(segments, [start({ changes: [change] })]);
    expect(next[0].toolInput).not.toBe(segments[0].toolInput);
    expect(next[0].toolInput?.['Content']).toBe(change.diff);
  });
});
