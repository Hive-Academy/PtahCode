import {
  CODEX_DENIED_TOOL_RESULT_TEXT,
  presentCodexTool,
} from '@ptah-extension/codex-runtime';
import type { CodexRuntimeEvent } from '@ptah-extension/codex-runtime';
import { CodexLaneEvents } from './codex-lane-events';
import { classifyLaneLimit } from '../../limits/lane-limit-classifier';

const identity = {
  contextId: 'lane',
  processGeneration: 1,
  threadId: 'thread',
  turnId: 'turn',
};
type Payload = CodexRuntimeEvent extends infer E
  ? E extends CodexRuntimeEvent
    ? Omit<E, keyof typeof identity | 'sequence'>
    : never
  : never;

function mapper() {
  const events = new CodexLaneEvents(identity);
  let sequence = 0;
  return (payload: Payload) =>
    events.map({ ...identity, sequence: ++sequence, ...payload });
}

describe('CodexLaneEvents', () => {
  it('accepts usage more than 100 ms after a completed terminal', async () => {
    const map = mapper();
    expect(map({ type: 'terminal', status: 'completed' }).awaitingUsage).toBe(
      true,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    const result = map({
      type: 'usage',
      usage: { inputTokens: 4, outputTokens: 2 },
    });
    expect(result.terminal).toBe('completed');
    expect(result.segments[0]?.turnTelemetry?.status).toBe('reported');
  });

  it('reports missing usage when the bounded drain ends', () => {
    const events = new CodexLaneEvents(identity);
    events.map({
      ...identity,
      sequence: 1,
      type: 'terminal',
      status: 'completed',
    });
    expect(events.finishPendingUsage()?.turnTelemetry?.status).toBe(
      'unavailable',
    );
  });
  it('ignores native subagent activity and still ends the turn', () => {
    const map = mapper();
    const activity = map({
      type: 'subagentActivity',
      activityId: 'card',
      cardToolCallId: 'card',
      agentThreadId: 'child',
      agentPath: '/root/child',
      kind: 'started',
      cycleOrdinal: 1,
      cycleId: 'card:1',
    });
    expect(activity).toEqual({ segments: [] });
    const terminal = map({
      type: 'terminal',
      status: 'completed',
      usage: { inputTokens: 4, outputTokens: 2 },
    });
    expect(terminal.terminal).toBe('completed');
  });
  it('renders async questions as ordinary text for lane users', () => {
    const map = mapper();
    expect(
      map({
        type: 'userInputAsync',
        itemId: 'question',
        text: 'Choose one',
        questions: [{ title: 'Which?', options: ['A'] }],
      }).segments,
    ).toEqual([{ type: 'text', content: 'Choose one', messageId: 'question' }]);
  });
  it('preserves ordered partial text and emits only a missing final suffix', () => {
    const map = mapper();
    expect(
      map({ type: 'textDelta', itemId: 'a', delta: 'Hello' }).segments,
    ).toEqual([{ type: 'text', content: 'Hello', messageId: 'a' }]);
    expect(
      map({ type: 'textDelta', itemId: 'b', delta: 'Other' }).segments[0]
        ?.content,
    ).toBe('Other');
    expect(
      map({ type: 'textFinal', itemId: 'a', text: 'Hello world' }).segments[0]
        ?.content,
    ).toBe(' world');
    expect(
      map({ type: 'textFinal', itemId: 'a', text: 'Hello world' }).segments,
    ).toEqual([]);
    expect(
      map({ type: 'textFinal', itemId: 'c', text: 'Final only' }).segments[0]
        ?.content,
    ).toBe('Final only');
  });

  it('maps reasoning separately and retains a final that differs from partial content', () => {
    const map = mapper();
    expect(
      map({ type: 'reasoning', itemId: 'a', text: 'Think', phase: 'delta' })
        .segments,
    ).toEqual([{ type: 'thinking', content: 'Think', messageId: 'a' }]);
    expect(
      map({ type: 'reasoning', itemId: 'a', text: 'Think', phase: 'final' })
        .segments,
    ).toEqual([]);
    expect(
      map({ type: 'textDelta', itemId: 'a', delta: 'draft' }).segments[0]?.type,
    ).toBe('text');
    expect(
      map({ type: 'textFinal', itemId: 'a', text: 'replacement' }).segments[0]
        ?.content,
    ).toBe('replacement');
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'links %s tool results by stable id',
    (status) => {
      const map = mapper();
      expect(
        map({
          type: 'toolStarted',
          toolId: 'tool-1',
          toolName: 'read',
          input: { path: '/file' },
        }).segments[0],
      ).toMatchObject({
        type: 'tool-call',
        toolCallId: 'tool-1',
        toolName: 'read',
        toolInput: { path: '/file' },
      });
      expect(
        map({
          type: 'toolCompleted',
          toolId: 'tool-1',
          status,
          output: 'result',
        }).segments[0],
      ).toEqual({
        type: status === 'failed' ? 'tool-result-error' : 'tool-result',
        content:
          status === 'cancelled' ? CODEX_DENIED_TOOL_RESULT_TEXT : 'result',
        toolCallId: 'tool-1',
        toolName: 'read',
      });
    },
  );

  it('does not invent a tool name for a completion without a start', () => {
    const map = mapper();
    expect(
      map({
        type: 'toolCompleted',
        toolId: 'unknown',
        status: 'completed',
        output: { ok: true },
      }).segments[0],
    ).not.toHaveProperty('toolName');
    expect(
      map({ type: 'toolStarted', toolId: 'x', toolName: 'tool', input: null })
        .segments[0],
    ).not.toHaveProperty('toolInput');
  });

  it('shows an MCP failure message when the result is absent', () => {
    const map = mapper();
    map({
      type: 'toolStarted',
      toolId: 'mcp-1',
      toolName: 'ptah/ptah_agent_report',
      input: {},
    });
    expect(
      map({
        type: 'toolCompleted',
        toolId: 'mcp-1',
        status: 'failed',
        output: null,
        errorText:
          'MCP tool call requires approval, but approval policy is never',
      }).segments,
    ).toEqual([
      {
        type: 'tool-result-error',
        content:
          'MCP tool call requires approval, but approval policy is never',
        toolCallId: 'mcp-1',
        toolName: 'mcp__ptah__ptah_agent_report',
      },
    ]);
  });

  it('uses a fixed failure message when an MCP result and error text are absent', () => {
    const map = mapper();
    map({
      type: 'toolStarted',
      toolId: 'mcp-2',
      toolName: 'ptah/ptah_agent_message',
      input: {},
    });
    expect(
      map({
        type: 'toolCompleted',
        toolId: 'mcp-2',
        status: 'failed',
        output: null,
      }).segments,
    ).toEqual([
      {
        type: 'tool-result-error',
        content: 'Tool call failed',
        toolCallId: 'mcp-2',
        toolName: 'mcp__ptah__ptah_agent_message',
      },
    ]);
  });

  it('presents command failures by exit code and file additions as FileChange', () => {
    const map = mapper();
    const started = map({
      type: 'toolStarted',
      toolId: 'command',
      toolName: 'commandExecution',
      input: { command: 'cmd.exe /c rg -n test' },
    }).segments[0];
    expect(started).toMatchObject({
      toolName: 'Bash',
      toolInput: { command: 'rg -n test' },
    });
    expect(started?.toolInput).not.toHaveProperty('raw_command');
    // The raw wrapped command stays in toolArgs for the trace.
    expect(started?.toolArgs).toBe(
      JSON.stringify({ command: 'cmd.exe /c rg -n test' }),
    );
    expect(
      map({
        type: 'toolCompleted',
        toolId: 'command',
        status: 'completed',
        output: 'oops',
        exitCode: 2,
      }).segments[0],
    ).toMatchObject({
      type: 'tool-result-error',
      content: 'oops\nCommand failed with exit code 2',
    });
    expect(
      map({
        type: 'toolStarted',
        toolId: 'file',
        toolName: 'fileChange',
        input: {
          changes: [
            { path: '/new', kind: { type: 'add' }, diff: 'new content' },
          ],
        },
      }).segments[0],
    ).toMatchObject({ toolName: 'FileChange' });
    expect(
      map({
        type: 'toolCompleted',
        toolId: 'file',
        status: 'completed',
        output: null,
      }).segments[0],
    ).toMatchObject({ toolName: 'FileChange' });
    expect(
      map({ type: 'file', itemId: 'file', path: '/new', operation: 'add' })
        .segments[0],
    ).toMatchObject({ type: 'file-change', toolCallId: 'file' });
  });

  it('keeps separate message identities for adjacent items', () => {
    const map = mapper();
    expect(
      map({ type: 'textDelta', itemId: 'first', delta: 'A' }).segments[0]
        ?.messageId,
    ).toBe('first');
    expect(
      map({ type: 'textFinal', itemId: 'first', text: 'AB' }).segments[0]
        ?.messageId,
    ).toBe('first');
    expect(
      map({ type: 'textDelta', itemId: 'second', delta: 'C' }).segments[0]
        ?.messageId,
    ).toBe('second');
    expect(
      map({
        type: 'reasoning',
        itemId: 'thought',
        text: 'think',
        phase: 'delta',
      }).segments[0]?.messageId,
    ).toBe('thought');
  });

  it('emits each valid snapshot as cumulative usage and the latest as the turn total', () => {
    const map = mapper();
    // A snapshot without both counters is not live usage.
    expect(map({ type: 'usage', usage: { inputTokens: 5 } }).segments).toEqual(
      [],
    );
    expect(
      map({
        type: 'usage',
        usage: {
          inputTokens: 10,
          cachedInputTokens: 4,
          outputTokens: 2,
          totalTokens: 12,
        },
      }).segments,
    ).toEqual([
      {
        type: 'info',
        content: 'Codex usage update.',
        usageScope: 'cumulative',
        usage: {
          inputTokens: 10,
          cacheReadTokens: 4,
          outputTokens: 2,
          totalTokens: 12,
        },
      },
    ]);
    expect(map({ type: 'terminal', status: 'completed' }).segments).toEqual([
      expect.objectContaining({
        type: 'info',
        content: 'Codex turn usage.',
        usageScope: 'turn',
        usage: {
          inputTokens: 10,
          cacheReadTokens: 4,
          outputTokens: 2,
          totalTokens: 12,
        },
      }),
    ]);
  });

  it('carries reported cache-write tokens so an estimate can split input', () => {
    const map = mapper();
    expect(
      map({
        type: 'terminal',
        status: 'completed',
        usage: {
          inputTokens: 10,
          cachedInputTokens: 4,
          cacheWriteInputTokens: 3,
          outputTokens: 2,
        },
      }).segments[0]?.usage,
    ).toEqual({
      inputTokens: 10,
      cacheReadTokens: 4,
      cacheWriteTokens: 3,
      outputTokens: 2,
    });
  });

  it.each(['before', 'after'])(
    'attributes turn usage received %s the terminal',
    (timing) => {
      const map = mapper();
      const counters = {
        uncachedInputTokens: 6,
        outputTokens: 3,
        cacheReadTokens: 4,
        cacheCreationTokens: 2,
        reasoningOutputTokens: 0,
        totalTokens: 15,
      };
      const usage: Payload = {
        type: 'usage',
        usage: {
          inputTokens: 12,
          cachedInputTokens: 4,
          cacheWriteInputTokens: 2,
          outputTokens: 3,
        },
        evidence: {
          threadId: 'thread',
          turnId: 'turn',
          modelId: 'gpt-5',
          total: counters,
          last: counters,
          timestamp: 0,
          terminalState: 'none',
          resetOrStale: false,
          accepted: true,
          epoch: 0,
          cacheSemanticsAmbiguous: false,
          lastExceedsTotal: false,
          diagnostics: [],
        },
      };
      const terminal: Payload = { type: 'terminal', status: 'completed' };
      const [first, last] =
        timing === 'before' ? [usage, terminal] : [terminal, usage];
      map(first);
      const completed = map(last);
      expect(completed.segments).toHaveLength(1);
      expect(completed.segments[0]?.usage).toMatchObject({
        model: 'gpt-5',
        inputTokens: 12,
        outputTokens: 3,
      });
      expect(completed.segments[0]?.turnTelemetry).toMatchObject({
        status: 'reported',
        usage: {
          turnId: 'turn',
          modelId: 'gpt-5',
          inputTokens: 12,
          outputTokens: 3,
        },
      });
    },
  );

  it('waits for trailing usage after a successful terminal', () => {
    const map = mapper();
    const completed = map({ type: 'terminal', status: 'completed' });
    expect(completed).toEqual({ segments: [], awaitingUsage: true });
    const trailing = map({
      type: 'usage',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
    expect(trailing.terminal).toBe('completed');
    expect(trailing.segments[0]?.usage).toEqual({
      inputTokens: 12,
      outputTokens: 3,
    });
    expect(trailing.segments[0]?.turnTelemetry).toMatchObject({
      status: 'reported',
      usage: { turnId: 'turn', inputTokens: 12, outputTokens: 3 },
    });
  });

  it('flushes one unavailable record when trailing usage never arrives', () => {
    const events = new CodexLaneEvents(identity);
    events.map({
      ...identity,
      sequence: 1,
      type: 'terminal',
      status: 'completed',
    });
    expect(events.finishPendingUsage()?.turnTelemetry).toMatchObject({
      status: 'unavailable',
      turnId: 'turn',
      reason: 'no-usage-event',
    });
    expect(events.finishPendingUsage()).toBeUndefined();
    expect(
      events.map({
        ...identity,
        sequence: 2,
        type: 'usage',
        usage: { inputTokens: 1, outputTokens: 1 },
      }).segments,
    ).toEqual([]);
  });

  it('waits for complete usage after an incomplete terminal snapshot', () => {
    const map = mapper();
    map({ type: 'usage', usage: { inputTokens: 10 } });
    expect(
      map({
        type: 'terminal',
        status: 'completed',
        usage: { outputTokens: 0, costUsd: 0, reasoningOutputTokens: 4 },
      }).awaitingUsage,
    ).toBe(true);
    expect(
      map({ type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } })
        .segments[0]?.turnTelemetry,
    ).toMatchObject({
      status: 'reported',
      usage: { inputTokens: 10, outputTokens: 4 },
    });
  });

  it.each(['completed', 'failed', 'interrupted'] as const)(
    'settles %s immediately, exactly once, without process exit',
    (status) => {
      const map = mapper();
      const result = map({ type: 'terminal', status });
      expect(result.terminal).toBe(status === 'completed' ? undefined : status);
      expect(
        result.segments.every((segment) => segment.usage === undefined),
      ).toBe(true);
      expect(map({ type: 'terminal', status })).toEqual({ segments: [] });
      expect(map({ type: 'textDelta', itemId: 'late', delta: 'late' })).toEqual(
        { segments: [] },
      );
    },
  );

  it('never forwards error payloads and deduplicates terminal errors', () => {
    const map = mapper();
    const error = {
      code: 'secret-code',
      message: 'Bearer secret\nraw subprocess output',
      retryable: false,
    };
    expect(map({ type: 'error', error }).segments).toEqual([]);
    expect(map({ type: 'error', error }).segments).toEqual([]);
    expect(map({ type: 'terminal', status: 'failed', error })).toEqual({
      segments: [{ type: 'error', content: 'Codex reported a runtime error.' }],
      terminal: 'failed',
    });
    expect(
      mapper()({ type: 'terminal', status: 'failed', error }).segments,
    ).toEqual([{ type: 'error', content: 'Codex reported a runtime error.' }]);
  });

  it('words a usage-limit failure so the lane-limit classifier records it', () => {
    const observedAt = Date.now();
    const error = {
      code: 'turnError',
      message: 'turn failed',
      retryable: false,
      limitReached: {
        reachedType: 'usage_limit_exceeded',
        resetsAt: observedAt + 2 * 60 * 60 * 1000,
      },
    };
    const map = mapper();
    expect(
      map({
        type: 'error',
        error: { code: 'turnError', message: 'turn failed', retryable: false },
      }).segments,
    ).toEqual([]);
    const [segment, ...otherSegments] = map({
      type: 'terminal',
      status: 'failed',
      error,
    }).segments;
    expect(otherSegments).toEqual([]);
    expect(segment?.content).toMatch(
      /^Codex usage limit reached\. Try again at /,
    );
    const classified = classifyLaneLimit({
      cliOrProvider: 'codex',
      texts: [segment?.content ?? ''],
      observedAt,
    });
    expect(classified?.pattern).toBe('codex-usage-limit');
    expect(classified?.resetsAt).toBeDefined();

    const later = mapper()({
      type: 'terminal',
      status: 'failed',
      error: {
        ...error,
        limitReached: {
          reachedType: 'usage_limit_exceeded',
          resetsAt: observedAt + 3 * 86_400_000,
        },
      },
    }).segments;
    expect(later).toEqual([
      { type: 'error', content: 'Codex usage limit reached.' },
    ]);
  });

  it('classifies a same-minute reset with unknown retry time', () => {
    const observedAt = Date.UTC(2026, 0, 1, 12, 0, 5);
    const now = jest.spyOn(Date, 'now').mockReturnValue(observedAt);
    try {
      const { segments } = mapper()({
        type: 'terminal',
        status: 'failed',
        error: {
          code: 'turnError',
          message: 'turn failed',
          retryable: false,
          limitReached: {
            reachedType: 'usage_limit_exceeded',
            resetsAt: observedAt + 15_000,
          },
        },
      });
      expect(segments).toEqual([
        { type: 'error', content: 'Codex usage limit reached.' },
      ]);
      const classified = classifyLaneLimit({
        cliOrProvider: 'codex',
        texts: segments.map(({ content }) => content),
        observedAt,
      });
      expect(classified?.pattern).toBe('codex-usage-limit');
      expect(classified?.resetsAt).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    { contextId: 'other' },
    { processGeneration: 2 },
    { threadId: 'other' },
    { turnId: 'other' },
  ])('rejects foreign events %j without consuming the sequence', (foreign) => {
    const events = new CodexLaneEvents(identity);
    expect(
      events.map({
        ...identity,
        ...foreign,
        sequence: 100,
        type: 'terminal',
        status: 'completed',
      }),
    ).toEqual({ segments: [] });
    expect(
      events.map({
        ...identity,
        sequence: 1,
        type: 'terminal',
        status: 'completed',
      }).terminal,
    ).toBeUndefined();
  });

  it('rejects replayed sequences', () => {
    const events = new CodexLaneEvents(identity);
    const event = {
      ...identity,
      sequence: 1,
      type: 'textDelta' as const,
      itemId: 'a',
      delta: 'one',
    };
    expect(events.map(event).segments).toHaveLength(1);
    expect(events.map(event).segments).toEqual([]);
  });

  it.each([
    ['add', 'added'],
    ['update', 'modified'],
    ['delete', 'deleted'],
  ] as const)('maps file %s', (operation, changeKind) => {
    expect(
      mapper()({
        type: 'file',
        itemId: 'file',
        path: '/file',
        operation,
        diff: 'diff',
      }).segments,
    ).toEqual([
      { type: 'file-change', content: '/file', changeKind, toolCallId: 'file' },
    ]);
  });

  it('represents unsupported image rendering and compaction honestly', () => {
    const map = mapper();
    expect(
      map({
        type: 'image',
        itemId: 'img',
        image: {
          type: 'image',
          data: 'sensitive-image-data',
          mediaType: 'image/png',
        },
      }).segments[0]?.content,
    ).toContain('does not render images');
    expect(map({ type: 'compaction', phase: 'completed' }).segments).toEqual([
      { type: 'info', content: 'Codex compaction completed.' },
    ]);
  });

  it('maps approval lifecycle without disclosing request details', () => {
    const map = mapper();
    const correlation = { ...identity, requestId: 1 };
    const requested = map({
      type: 'approvalRequested',
      request: {
        ...correlation,
        kind: 'command',
        normalizedHome: '/codex',
        workspaceId: 'workspace',
        providerId: 'codex',
        message: 'private request',
        details: { secret: 'private detail' },
      },
    });
    expect(requested.segments).toEqual([
      { type: 'info', content: 'Codex is waiting for approval.' },
    ]);
    expect(
      map({ type: 'approvalSettled', correlation, decision: 'decline' })
        .segments,
    ).toEqual([{ type: 'info', content: 'Codex approval: decline.' }]);
  });

  it('scrubs both toolArgs and toolInput for desktop secret tools including rejected calls', () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const map = mapper();

    const startedType = map({
      type: 'toolStarted',
      toolId: 'tc-type',
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      input: { text: sentinel },
    });
    const completedType = map({
      type: 'toolCompleted',
      toolId: 'tc-type',
      status: 'failed',
      output: null,
      errorText: 'Rejected by host',
    });

    const startedKeys = map({
      type: 'toolStarted',
      toolId: 'tc-keys',
      toolName: 'ptah_desktop_press_keys',
      input: { keys: ['Control', 'a', 'Enter'] },
    });
    const completedKeys = map({
      type: 'toolCompleted',
      toolId: 'tc-keys',
      status: 'cancelled',
      output: null,
    });

    const dump = JSON.stringify([
      startedType,
      completedType,
      startedKeys,
      completedKeys,
    ]);
    expect(dump).not.toContain(sentinel);
    expect(startedType.segments[0]).toMatchObject({
      toolInput: { text: '[redacted]' },
      toolArgs: JSON.stringify({ text: '[redacted]' }),
    });
    expect(startedKeys.segments[0]).toMatchObject({
      toolInput: { keys: '[redacted]' },
      toolArgs: JSON.stringify({ keys: '[redacted]' }),
    });
  });

  it('scrubs both toolArgs and toolInput for native Codex slash spelling ptah/ptah_desktop_type_text and ptah/ptah_desktop_press_keys', () => {
    const sentinel = 'SECRET42';
    const map = mapper();

    const startedType = map({
      type: 'toolStarted',
      toolId: 'tc-slash-type',
      toolName: 'ptah/ptah_desktop_type_text',
      input: { text: sentinel },
    });
    const startedKeys = map({
      type: 'toolStarted',
      toolId: 'tc-slash-keys',
      toolName: 'ptah/ptah_desktop_press_keys',
      input: { keys: ['Control', 'a', 'Enter'] },
    });

    const dump = JSON.stringify([startedType, startedKeys]);
    expect(dump).not.toContain(sentinel);
    expect(dump).not.toContain('"a"');
    expect(startedType.segments[0]).toMatchObject({
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      toolInput: { text: '[redacted]' },
      toolArgs: JSON.stringify({ text: '[redacted]' }),
    });
    expect(startedKeys.segments[0]).toMatchObject({
      toolName: 'mcp__ptah__ptah_desktop_press_keys',
      toolInput: { keys: '[redacted]' },
      toolArgs: JSON.stringify({ keys: '[redacted]' }),
    });
  });
});
