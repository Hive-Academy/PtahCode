/**
 * ToolTrace — the bounded tool-call record a scheduled run keeps (issue
 * #1687). The cases that matter are the window (a runaway run must not grow
 * the row) and the pairing (a result attached to the wrong call would make a
 * stopped run read backwards).
 */
import 'reflect-metadata';
import { redactMcpErrorText } from '@ptah-extension/agent-sdk';
import {
  ToolTrace,
  TOOL_TRACE_MAX_ENTRIES,
  TOOL_TRACE_TEXT_CAP,
  serializeRedactedJson,
  toolResultText,
} from './tool-trace';

const identity = (text: string): string => text;

function assistantToolUse(id: string, name: string, input: unknown): unknown {
  return {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input }] },
  };
}

function userToolResult(
  id: string,
  content: unknown,
  isError = false,
): unknown {
  return {
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: id, content, is_error: isError },
      ],
    },
  };
}

describe('ToolTrace', () => {
  it('pairs a tool call with its result', () => {
    const trace = new ToolTrace(identity);
    trace.record(assistantToolUse('tu-1', 'Read', { file_path: 'a.ts' }));
    trace.record(userToolResult('tu-1', 'contents'));

    expect(trace.snapshot()).toEqual([
      {
        tool: 'Read',
        toolUseId: 'tu-1',
        input: '{"file_path":"a.ts"}',
        result: 'contents',
      },
    ]);
  });

  it('marks an error tool result as an error', () => {
    const trace = new ToolTrace(identity);
    trace.record(assistantToolUse('tu-1', 'Bash', { command: 'x' }));
    trace.record(userToolResult('tu-1', 'denied', true));

    expect(trace.snapshot()[0]).toMatchObject({
      isError: true,
      result: 'denied',
    });
  });

  it(`keeps only the last ${TOOL_TRACE_MAX_ENTRIES} calls`, () => {
    const trace = new ToolTrace(identity);
    for (let i = 0; i < TOOL_TRACE_MAX_ENTRIES + 5; i += 1) {
      trace.record(assistantToolUse(`tu-${i}`, 'Read', { i }));
    }

    expect(trace.size).toBe(TOOL_TRACE_MAX_ENTRIES);
    const kept = trace.snapshot();
    expect(kept[0].toolUseId).toBe('tu-5');
    expect(kept[kept.length - 1].toolUseId).toBe(
      `tu-${TOOL_TRACE_MAX_ENTRIES + 4}`,
    );
  });

  it('drops a result whose call already left the window', () => {
    const trace = new ToolTrace(identity);
    trace.record(assistantToolUse('tu-old', 'Read', {}));
    for (let i = 0; i < TOOL_TRACE_MAX_ENTRIES; i += 1) {
      trace.record(assistantToolUse(`tu-${i}`, 'Read', {}));
    }
    trace.record(userToolResult('tu-old', 'late result'));

    expect(trace.snapshot().some((entry) => entry.toolUseId === 'tu-old')).toBe(
      false,
    );
    expect(trace.snapshot().every((entry) => entry.result === undefined)).toBe(
      true,
    );
  });

  it('caps input and result text', () => {
    const trace = new ToolTrace(identity);
    trace.record(
      assistantToolUse('tu-1', 'Bash', { command: 'x'.repeat(900) }),
    );
    trace.record(userToolResult('tu-1', 'y'.repeat(900)));

    const [entry] = trace.snapshot();
    expect(entry.input).toHaveLength(TOOL_TRACE_TEXT_CAP);
    expect(entry.result).toHaveLength(TOOL_TRACE_TEXT_CAP);
  });

  it('applies the redactor to input, result and refusal text', () => {
    const trace = new ToolTrace(() => 'redacted');
    trace.record(assistantToolUse('tu-1', 'Bash', { command: 'secret' }));
    trace.record(userToolResult('tu-1', 'secret output'));

    expect(trace.snapshot()[0]).toMatchObject({
      input: 'redacted',
      result: 'redacted',
    });
  });

  it('redacts quoted env assignments and nested JSON bodies before JSON serialization', () => {
    const trace = new ToolTrace(redactMcpErrorText);
    trace.record(
      assistantToolUse('tu-1', 'Bash', {
        command: 'export DB_PASSWORD="fake-pw-alpha-99"',
      }),
    );
    trace.record(
      assistantToolUse('tu-2', 'Bash', {
        command: 'curl -d \'{"password":"fake-pw-beta-88"}\'',
      }),
    );
    trace.record(
      assistantToolUse('tu-3', 'Http', {
        body: {
          password: 'fake-pw-gamma-77',
          nested: { api_key: 'fake-key-delta-66' },
        },
      }),
    );

    const entries = trace.snapshot();
    expect(entries[0].input).not.toContain('fake-pw-alpha-99');
    expect(entries[1].input).not.toContain('fake-pw-beta-88');
    expect(entries[2].input).not.toContain('fake-pw-gamma-77');
    expect(entries[2].input).not.toContain('fake-key-delta-66');
    expect(entries[0].input).toContain('***redacted***');
    expect(entries[1].input).toContain('***redacted***');
    expect(entries[2].input).toContain('***redacted***');
  });

  it('redacts backslash-escaped and multi-word quoted secrets in trace inputs and results', () => {
    const trace = new ToolTrace(redactMcpErrorText);
    trace.record(
      assistantToolUse('tu-1', 'Bash', {
        command: 'curl -d "{\\"password\\":\\"fake-trace-curl-11\\"}"',
      }),
    );
    trace.record(
      userToolResult(
        'tu-1',
        '{"stdout":"{\\"password\\":\\"fake-trace-nested-22\\"}"}',
      ),
    );
    trace.record(
      assistantToolUse('tu-2', 'Bash', {
        command:
          'bash -c "export DB_PASSWORD=\\"fake-trace-bash-33\\"" && DB_PASSWORD="two words fake-44"',
      }),
    );
    trace.record(userToolResult('tu-2', 'DB_PASSWORD="two words fake-55"'));

    const entries = trace.snapshot();
    for (const secret of [
      'fake-trace-curl-11',
      'fake-trace-nested-22',
      'fake-trace-bash-33',
      'two words',
      'fake-44',
      'fake-55',
    ]) {
      expect(JSON.stringify(entries)).not.toContain(secret);
    }
    expect(entries[0].result).toContain('***redacted***');
    expect(entries[1].result).toContain('DB_PASSWORD="***redacted***"');
  });

  it('returns undefined when serializeRedactedJson receives undefined and rejects cycles', () => {
    expect(
      serializeRedactedJson(undefined, redactMcpErrorText),
    ).toBeUndefined();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => serializeRedactedJson(cyclic, redactMcpErrorText)).toThrow();
  });

  it('records a refusal on the call it refused', () => {
    const trace = new ToolTrace(identity);
    trace.record(assistantToolUse('tu-1', 'Bash', {}));

    trace.recordRefusal('tu-1', 'Bash', 'the user does not want this');

    expect(trace.snapshot()[0]).toMatchObject({
      toolUseId: 'tu-1',
      result: 'the user does not want this',
      isError: true,
    });
  });

  it('keeps a refusal whose call already left the window', () => {
    const trace = new ToolTrace(identity);

    trace.recordRefusal('tu-gone', 'Bash', 'denied');

    expect(trace.snapshot()).toEqual([
      { tool: 'Bash', toolUseId: 'tu-gone', result: 'denied', isError: true },
    ]);
  });

  it('keeps a refusal without a reason in the trace without overwriting existing results', () => {
    const trace = new ToolTrace(identity);
    trace.record(assistantToolUse('tu-1', 'Bash', { command: 'rm' }));
    trace.record(userToolResult('tu-1', 'existing result', true));

    trace.recordRefusal('tu-1', 'Bash', undefined, '{"command":"rm"}');
    trace.recordRefusal('tu-2', 'Write', undefined, '{"path":"a"}');

    expect(trace.snapshot()).toEqual([
      {
        tool: 'Bash',
        toolUseId: 'tu-1',
        input: '{"command":"rm"}',
        result: 'existing result',
        isError: true,
      },
      {
        tool: 'Write',
        toolUseId: 'tu-2',
        input: '{"path":"a"}',
        isError: true,
      },
    ]);
  });

  it('serializes null when no call was made and JSON otherwise', () => {
    const empty = new ToolTrace(identity);
    expect(empty.serialize()).toBeNull();

    empty.record(assistantToolUse('tu-1', 'Read', {}));
    expect(JSON.parse(empty.serialize() as string)).toHaveLength(1);
  });

  it('ignores messages that are not tool traffic', () => {
    const trace = new ToolTrace(identity);
    trace.record(null);
    trace.record('text');
    trace.record({ type: 'system', subtype: 'init' });
    trace.record({ type: 'assistant', message: { content: 'plain text' } });

    expect(trace.serialize()).toBeNull();
  });
});

describe('toolResultText', () => {
  it('keeps a plain string as is', () => {
    expect(toolResultText('done')).toBe('done');
  });

  it('joins text blocks and drops images', () => {
    expect(
      toolResultText([
        { type: 'text', text: 'first' },
        { type: 'image', source: {} },
        { type: 'text', text: 'second' },
        { type: 'tool_use' },
      ]),
    ).toBe('first\nsecond');
  });

  it('returns empty text for anything else', () => {
    expect(toolResultText(undefined)).toBe('');
    expect(toolResultText({ type: 'text', text: 'x' })).toBe('');
  });
});
