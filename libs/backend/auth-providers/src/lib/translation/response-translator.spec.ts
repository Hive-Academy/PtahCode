/**
 * OpenAI Response Translator — unit specs.
 *
 * Surface under test:
 *   - `OpenAIResponseTranslator.translateChunk()` converts OpenAI SSE chunks
 *     into Anthropic SSE event strings.
 *   - Full streaming lifecycle: message_start (on first chunk) →
 *     content_block_start (text or tool_use) → content_block_delta stream →
 *     content_block_stop → message_delta + message_stop (on finalize or
 *     finish_reason).
 *   - Multi-tool-call accumulation: each tool index gets its own Anthropic
 *     content block index to avoid collisions when the model calls parallel
 *     tools.
 *   - stop_reason inference: if any tool calls were seen in the stream the
 *     translator MUST emit stop_reason='tool_use' regardless of the
 *     upstream finish_reason (prevents premature SDK termination).
 *   - Idempotent finalize(): calling finalize after the stream already
 *     terminated via finish_reason is a no-op.
 *
 * Inline snapshots are used for the full round-trip assertions where event
 * ordering + framing is the load-bearing property.
 *
 * Source-under-test:
 *   `libs/backend/agent-sdk/src/lib/openai-translation/response-translator.ts`
 */

import {
  OpenAIResponseTranslator,
  repairToolArgumentsJson,
} from './response-translator';
import type {
  OpenAIStreamChunk,
  OpenAIStreamChoice,
} from './openai-translation.types';

// ---------------------------------------------------------------------------
// Helpers — parse a single SSE event string the translator produces into a
// typed {event, data} pair so assertions read clearly.
// ---------------------------------------------------------------------------

interface ParsedEvent {
  event: string;
  data: Record<string, unknown>;
}

function parse(sse: string): ParsedEvent {
  const lines = sse.split('\n');
  const eventLine = lines.find((l) => l.startsWith('event: ')) ?? '';
  const dataLine = lines.find((l) => l.startsWith('data: ')) ?? '';
  return {
    event: eventLine.slice(7),
    data: JSON.parse(dataLine.slice(6)) as Record<string, unknown>,
  };
}

function parseAll(sseArray: readonly string[]): ParsedEvent[] {
  return sseArray.map(parse);
}

function textChunk(text: string): OpenAIStreamChunk {
  return {
    choices: [
      {
        index: 0,
        delta: { content: text },
      } as OpenAIStreamChoice,
    ],
  };
}

function toolCallChunk(
  index: number,
  opts: { id?: string; name?: string; args?: string },
): OpenAIStreamChunk {
  const toolDelta: {
    index: number;
    id?: string;
    type?: 'function';
    function: { name?: string; arguments?: string };
  } = {
    index,
    function: {},
  };
  if (opts.id) {
    toolDelta.id = opts.id;
    toolDelta.type = 'function';
  }
  if (opts.name) toolDelta.function.name = opts.name;
  if (opts.args) toolDelta.function.arguments = opts.args;
  return {
    choices: [
      {
        index: 0,
        delta: { tool_calls: [toolDelta] },
      } as OpenAIStreamChoice,
    ],
  };
}

function finishChunk(reason: string): OpenAIStreamChunk {
  return {
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: reason,
      } as OpenAIStreamChoice,
    ],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 50,
      total_tokens: 150,
    },
  };
}

// ---------------------------------------------------------------------------
// Text-only stream
// ---------------------------------------------------------------------------

describe('OpenAIResponseTranslator — text-only streaming round-trip', () => {
  it('emits message_start → content_block_start (text) → text_delta → content_block_stop → message_delta(end_turn) → message_stop', () => {
    const t = new OpenAIResponseTranslator('claude-sonnet-4', 'req-abc');

    const all: string[] = [];
    all.push(...t.translateChunk(textChunk('Hello ')));
    all.push(...t.translateChunk(textChunk('world')));
    all.push(...t.translateChunk(finishChunk('stop')));

    const parsed = parseAll(all);
    const sequence = parsed.map((p) => p.event);
    expect(sequence).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);

    // message_start carries model + request id framing.
    expect(parsed[0].data).toMatchObject({
      type: 'message_start',
      message: expect.objectContaining({
        id: 'msg_req-abc',
        model: 'claude-sonnet-4',
        role: 'assistant',
      }),
    });

    // text_delta payloads match chunk order.
    expect(parsed[2].data).toMatchObject({
      delta: { type: 'text_delta', text: 'Hello ' },
      index: 0,
    });
    expect(parsed[3].data).toMatchObject({
      delta: { type: 'text_delta', text: 'world' },
    });

    // No tool calls → end_turn.
    expect(parsed[5].data).toMatchObject({
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 50 },
    });
  });

  it('skips empty-string and null text deltas (no redundant content_block events)', () => {
    const t = new OpenAIResponseTranslator('m', 'req');
    const out1 = t.translateChunk({
      choices: [{ index: 0, delta: { content: '' } } as OpenAIStreamChoice],
    });
    const out2 = t.translateChunk({
      choices: [{ index: 0, delta: { content: null } } as OpenAIStreamChoice],
    });
    // First chunk still emits message_start — but no content_block_start /
    // delta for the empty content.
    expect(out1.map(parse).map((e) => e.event)).toEqual(['message_start']);
    expect(out2).toEqual([]); // message_start already sent, empty content = no events
  });
});

// ---------------------------------------------------------------------------
// Tool-call stream
// ---------------------------------------------------------------------------

describe('OpenAIResponseTranslator — tool-call streaming', () => {
  it('accumulates id/name/arguments across deltas and emits tool_use content block with input_json_delta chunks', () => {
    const t = new OpenAIResponseTranslator('m', 'req-1');

    const events: string[] = [];
    // First tool delta: id + name
    events.push(
      ...t.translateChunk(
        toolCallChunk(0, { id: 'call_A', name: 'search', args: '{"q":' }),
      ),
    );
    // Next tool deltas: argument continuations
    events.push(...t.translateChunk(toolCallChunk(0, { args: '"ptah"}' })));
    events.push(...t.translateChunk(finishChunk('tool_calls')));

    const parsed = parseAll(events);
    const seq = parsed.map((p) => p.event);
    expect(seq).toEqual([
      'message_start',
      'content_block_start', // tool_use
      'content_block_delta', // input_json_delta 1
      'content_block_delta', // input_json_delta 2
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);

    expect(parsed[1].data).toMatchObject({
      content_block: {
        type: 'tool_use',
        id: 'call_A',
        name: 'search',
        input: {},
      },
    });
    expect(parsed[2].data).toMatchObject({
      delta: { type: 'input_json_delta', partial_json: '{"q":' },
    });
    expect(parsed[3].data).toMatchObject({
      delta: { type: 'input_json_delta', partial_json: '"ptah"}' },
    });

    // stop_reason MUST be 'tool_use' so the SDK continues the agentic loop.
    expect(parsed[5].data).toMatchObject({
      delta: { stop_reason: 'tool_use', stop_sequence: null },
    });
  });

  it("forces stop_reason='tool_use' even when upstream reports finish_reason='stop' after tool calls", () => {
    const t = new OpenAIResponseTranslator('m', 'req-2');

    const events: string[] = [];
    events.push(
      ...t.translateChunk(
        toolCallChunk(0, { id: 'call_X', name: 'go', args: '{}' }),
      ),
    );
    events.push(...t.translateChunk(finishChunk('stop')));

    const parsed = parseAll(events);
    const messageDelta = parsed.find((p) => p.event === 'message_delta');
    // The upstream response omitted the tool-call stop reason.
    expect(messageDelta?.data).toMatchObject({
      delta: { stop_reason: 'tool_use' },
    });
  });

  it('assigns a unique block index to each parallel tool call', () => {
    const t = new OpenAIResponseTranslator('m', 'req-par');

    const events: string[] = [];
    events.push(
      ...t.translateChunk(
        toolCallChunk(0, { id: 'call_0', name: 'first', args: '{}' }),
      ),
    );
    events.push(
      ...t.translateChunk(
        toolCallChunk(1, { id: 'call_1', name: 'second', args: '{}' }),
      ),
    );
    events.push(...t.translateChunk(finishChunk('tool_calls')));

    const starts = parseAll(events).filter(
      (p) => p.event === 'content_block_start',
    );
    expect(starts).toHaveLength(2);
    const idx0 = starts[0].data['index'] as number;
    const idx1 = starts[1].data['index'] as number;
    expect(idx0).not.toBe(idx1);
  });

  it('maps finish_reason=length → max_tokens when no tool calls were present', () => {
    const t = new OpenAIResponseTranslator('m', 'req-len');
    const events = [
      ...t.translateChunk(textChunk('truncated')),
      ...t.translateChunk(finishChunk('length')),
    ];
    const messageDelta = parseAll(events).find(
      (p) => p.event === 'message_delta',
    );
    expect(messageDelta?.data).toMatchObject({
      delta: { stop_reason: 'max_tokens' },
    });
  });
});

// ---------------------------------------------------------------------------
// Edge cases: finalize(), empty stream, idempotence
// ---------------------------------------------------------------------------

describe('OpenAIResponseTranslator — finalize() edge cases', () => {
  it('finalize() on a translator that never saw a chunk emits message_start + message_delta(end_turn) + message_stop', () => {
    const t = new OpenAIResponseTranslator('m', 'req-empty');
    const events = parseAll(t.finalize());
    expect(events.map((e) => e.event)).toEqual([
      'message_start',
      'message_delta',
      'message_stop',
    ]);
  });

  it('finalize() is idempotent after a finish_reason already terminated the stream', () => {
    const t = new OpenAIResponseTranslator('m', 'req-term');
    void t.translateChunk(textChunk('done'));
    void t.translateChunk(finishChunk('stop'));
    const extra = t.finalize();
    expect(extra).toEqual([]);
  });

  it('captures usage from the final chunk and surfaces it in the message_delta event', () => {
    const t = new OpenAIResponseTranslator('m', 'req-u');
    const events = [
      ...t.translateChunk(textChunk('x')),
      ...t.translateChunk(finishChunk('stop')),
    ];
    const md = parseAll(events).find((p) => p.event === 'message_delta');
    expect(md?.data).toMatchObject({ usage: { output_tokens: 50 } });
  });
});

// ---------------------------------------------------------------------------
// Hardened tool-call path (opt-in: { hardenToolCalls: true })
// ---------------------------------------------------------------------------

function hardened(requestId = 'req-h'): OpenAIResponseTranslator {
  return new OpenAIResponseTranslator('m', requestId, {
    hardenToolCalls: true,
  });
}

function run(t: OpenAIResponseTranslator, chunks: OpenAIStreamChunk[]) {
  const events: string[] = [];
  for (const chunk of chunks) events.push(...t.translateChunk(chunk));
  events.push(...t.finalize());
  return parseAll(events);
}

function toolUseInputs(parsed: ParsedEvent[]): Array<{
  index: number;
  name: unknown;
  input: unknown;
}> {
  const out: Array<{ index: number; name: unknown; input: unknown }> = [];
  for (const start of parsed) {
    const block = start.data['content_block'] as
      | Record<string, unknown>
      | undefined;
    if (start.event !== 'content_block_start' || block?.['type'] !== 'tool_use')
      continue;
    const index = start.data['index'] as number;
    const delta = parsed.find(
      (p) =>
        p.event === 'content_block_delta' &&
        p.data['index'] === index &&
        (p.data['delta'] as Record<string, unknown>)['type'] ===
          'input_json_delta',
    );
    const json = (delta?.data['delta'] as Record<string, unknown>)[
      'partial_json'
    ] as string;
    out.push({ index, name: block['name'], input: JSON.parse(json) });
  }
  return out;
}

function textBlocks(parsed: ParsedEvent[]): string[] {
  return parsed
    .filter(
      (p) =>
        p.event === 'content_block_delta' &&
        (p.data['delta'] as Record<string, unknown>)['type'] === 'text_delta',
    )
    .map((p) => (p.data['delta'] as Record<string, unknown>)['text'] as string);
}

function stopReason(parsed: ParsedEvent[]): unknown {
  const md = parsed.find((p) => p.event === 'message_delta');
  return (md?.data['delta'] as Record<string, unknown>)['stop_reason'];
}

describe('OpenAIResponseTranslator — hardened tool calls', () => {
  it('emits one clean tool_use block for a valid streamed call', () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_A', name: 'search', args: '{"q":' }),
      toolCallChunk(0, { args: '"ptah",' }),
      toolCallChunk(0, { args: '"n":3}' }),
      finishChunk('tool_calls'),
    ]);

    expect(parsed.map((p) => p.event)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
    expect(parsed[1].data).toMatchObject({
      index: 0,
      content_block: { type: 'tool_use', id: 'call_A', name: 'search' },
    });
    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'search', input: { q: 'ptah', n: 3 } },
    ]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it('reassembles arguments split across many chunks', () => {
    const args = '{"path":"src/lib/a.ts","lines":[1,2,3],"deep":{"ok":true}}';
    const chunks = [toolCallChunk(0, { id: 'call_B', name: 'read' })];
    for (const ch of args) chunks.push(toolCallChunk(0, { args: ch }));
    chunks.push(finishChunk('tool_calls'));

    expect(toolUseInputs(run(hardened(), chunks))[0].input).toEqual(
      JSON.parse(args),
    );
  });

  it('keeps argument chunks that arrive before the tool name', () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_C', args: '{"a":' }),
      toolCallChunk(0, { name: 'write', args: '1,' }),
      toolCallChunk(0, { args: '"b":2}' }),
      finishChunk('tool_calls'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'write', input: { a: 1, b: 2 } },
    ]);
  });

  it('repairs JSON truncated at the end (missing closers)', () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, {
        id: 'call_D',
        name: 'edit',
        args: '{"file":"x.ts","opts":{"dry":true,',
      }),
      finishChunk('tool_calls'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'edit', input: { file: 'x.ts', opts: { dry: true } } },
    ]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it('turns unrepairable JSON into a text block and ends the turn cleanly', () => {
    const t = hardened();
    let parsed: ParsedEvent[] = [];
    expect(() => {
      parsed = run(t, [
        toolCallChunk(0, { id: 'call_E', name: 'bash', args: '{"cmd": ls -la}' }),
        finishChunk('stop'),
      ]);
    }).not.toThrow();

    expect(toolUseInputs(parsed)).toEqual([]);
    expect(textBlocks(parsed)).toEqual([
      expect.stringContaining('"bash"'),
    ]);
    expect(textBlocks(parsed)[0]).toContain('not valid JSON');
    expect(stopReason(parsed)).toBe('end_turn');
    expect(parsed[parsed.length - 1].event).toBe('message_stop');
    const starts = parsed.filter((p) => p.event === 'content_block_start');
    const stops = parsed.filter((p) => p.event === 'content_block_stop');
    expect(stops).toHaveLength(starts.length);
  });

  it("ends with end_turn when finish_reason='tool_calls' but the only call failed", () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_F', name: 'grep', args: '{"pattern": }' }),
      finishChunk('tool_calls'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([]);
    expect(stopReason(parsed)).toBe('end_turn');
  });

  it("treats finish_reason='length' mid-call as a failure even when the JSON parses", () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_G', name: 'write', args: '{"a":1}' }),
      finishChunk('length'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([]);
    expect(textBlocks(parsed)[0]).toContain('"write"');
    expect(stopReason(parsed)).toBe('max_tokens');
  });

  it('keeps a valid parallel call when another index fails', () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_0', name: 'first', args: '{"ok":' }),
      toolCallChunk(0, { args: 'true}' }),
      toolCallChunk(1, { id: 'call_1', name: 'second', args: '{"x": nope' }),
      toolCallChunk(2, { id: 'call_2', name: 'third', args: '{}' }),
      finishChunk('tool_calls'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'first', input: { ok: true } },
      { index: 2, name: 'third', input: {} },
    ]);
    expect(textBlocks(parsed)).toEqual([expect.stringContaining('"second"')]);
    const blockStarts = parsed
      .filter((p) => p.event === 'content_block_start')
      .map((p) => p.data['index']);
    expect(blockStarts).toEqual([0, 1, 2]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it('reassembles a call whose deltas interleave with another index (0, 1, 0)', () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_0', name: 'write', args: '{"text":"hel' }),
      toolCallChunk(1, { id: 'call_1', name: 'read', args: '{"path":"a"}' }),
      toolCallChunk(0, { args: 'lo world","n":1}' }),
      finishChunk('tool_calls'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'write', input: { text: 'hello world', n: 1 } },
      { index: 1, name: 'read', input: { path: 'a' } },
    ]);
    expect(textBlocks(parsed)).toEqual([]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it("treats interleaved calls (0, 1, 0) ending in finish_reason='length' as truncated", () => {
    const parsed = run(hardened(), [
      toolCallChunk(0, { id: 'call_0', name: 'write', args: '{"text":"hel' }),
      toolCallChunk(1, { id: 'call_1', name: 'read', args: '{"path":"a"}' }),
      toolCallChunk(0, { args: 'lo world","n":1}' }),
      finishChunk('length'),
    ]);

    expect(toolUseInputs(parsed)).toEqual([]);
    expect(textBlocks(parsed)).toEqual([
      expect.stringContaining('"write"'),
      expect.stringContaining('"read"'),
    ]);
    const starts = parsed
      .filter((p) => p.event === 'content_block_start')
      .map((p) => p.data['index']);
    expect(starts).toEqual([0, 1]);
    expect(stopReason(parsed)).toBe('max_tokens');
  });

  it('keeps block indexes increasing across text, tool and text', () => {
    const parsed = run(hardened(), [
      textChunk('before '),
      toolCallChunk(0, { id: 'call_T', name: 'go', args: '{}' }),
      textChunk('after'),
      finishChunk('stop'),
    ]);

    const starts = parsed
      .filter((p) => p.event === 'content_block_start')
      .map((p) => p.data['index']);
    expect(starts).toEqual([0, 1, 2]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it('flushes a pending call on finalize() when the stream ends without finish_reason', () => {
    const t = hardened();
    const parsed = run(t, [
      toolCallChunk(0, { id: 'call_H', name: 'list', args: '{"dir":"."}' }),
    ]);

    expect(toolUseInputs(parsed)).toEqual([
      { index: 0, name: 'list', input: { dir: '.' } },
    ]);
    expect(stopReason(parsed)).toBe('tool_use');
  });

  it('finalize({ abnormal: true }) reports an open call as failed even when it parses', () => {
    const t = hardened();
    const events: string[] = [];
    events.push(
      ...t.translateChunk(
        toolCallChunk(0, { id: 'call_X', name: 'read', args: '{"path":"a"}' }),
      ),
    );
    events.push(...t.finalize({ abnormal: true }));
    const parsed = parseAll(events);

    expect(toolUseInputs(parsed)).toEqual([]);
    expect(textBlocks(parsed)[0]).toContain('"read"');
    expect(stopReason(parsed)).toBe('end_turn');
  });

  it.each([false, true])(
    'finalize() is a no-op on a second call (hardenToolCalls=%s)',
    (hardenToolCalls) => {
      const t = new OpenAIResponseTranslator('m', 'req-idem', {
        hardenToolCalls,
      });
      void t.translateChunk(textChunk('x'));
      expect(t.finalize().length).toBeGreaterThan(0);
      expect(t.finalize()).toEqual([]);
    },
  );
});

describe('repairToolArgumentsJson', () => {
  it.each([
    ['```json\n{"a":1}\n```', '{"a":1}'],
    ['```\n{"a":1}\n```', '{"a":1}'],
    ['{"a":1,}', '{"a":1}'],
    ['{"a":[1,2,],}', '{"a":[1,2]}'],
    ['{"a":"unterminated', '{"a":"unterminated"}'],
    ['{"a":{"b":[1', '{"a":{"b":[1]}}'],
    ['{"s":"keep , } ] inside"', '{"s":"keep , } ] inside"}'],
  ])('repairs %j', (raw, expected) => {
    expect(repairToolArgumentsJson(raw)).toBe(expected);
  });

  it('does not invent a value for a dangling key', () => {
    expect(() => JSON.parse(repairToolArgumentsJson('{"a":'))).toThrow();
  });

  it('leaves a mismatched closer unrepaired', () => {
    expect(() => JSON.parse(repairToolArgumentsJson('{"a":[1}'))).toThrow();
  });
});

describe('OpenAIResponseTranslator — legacy path pinned when not hardened', () => {
  it('emits the exact legacy SSE strings with { hardenToolCalls: false }', () => {
    const chunks = [
      toolCallChunk(0, { id: 'call_A', name: 'search', args: '{"q":' }),
      toolCallChunk(0, { args: '"ptah"}' }),
      toolCallChunk(1, { id: 'call_B', name: 'other', args: '{bad' }),
      finishChunk('tool_calls'),
    ];
    const explicitOff = new OpenAIResponseTranslator('m', 'req-pin', {
      hardenToolCalls: false,
    });
    const events: string[] = [];
    for (const c of chunks) events.push(...explicitOff.translateChunk(c));
    events.push(...explicitOff.finalize());

    expect(events).toEqual([
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_req-pin","type":"message","role":"assistant","content":[],"model":"m","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_A","name":"search","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"ptah\\"}"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_B","name":"other","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{bad"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":50}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]);
  });
});
