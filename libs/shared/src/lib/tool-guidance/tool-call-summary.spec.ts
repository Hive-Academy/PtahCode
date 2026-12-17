import {
  MAX_PENDING_TOOL_CALLS,
  MAX_TOOL_CALL_SUMMARY_TOOLS,
  cloneToolCallSummary,
  createToolCallSummary,
  normalizeToolSummaryKey,
  pendingToolCallCount,
  recordToolCall,
  recordToolResult,
  recordToolSegment,
  releaseToolCallSummary,
  summarizeToolCallSegments,
} from './tool-call-summary';

describe('tool-call-summary (shared core)', () => {
  it('pairs Antigravity command results and counts the schema read as native discovery', () => {
    const summary = createToolCallSummary();
    const schema =
      '.gemini/antigravity-cli/mcp/ptah_lane/ptah_search_files.json';
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'schema',
      toolName: `File ../../${schema}`,
      toolInput: { Path: `/home/user/${schema}` },
    });
    recordToolSegment(summary, { type: 'command', toolCallId: 'schema' });
    const toolCallId = 'call_2797044200624278596';
    const toolName = 'MCP Tool ptah_search_files';
    const toolInput = {
      Arguments: { pattern: 'CLAUDE.md' },
      ServerName: 'ptah_lane',
      ToolName: 'ptah_search_files',
    };
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId,
      toolName,
      toolArgs: JSON.stringify(toolInput),
      toolInput,
    });
    recordToolSegment(summary, {
      type: 'command',
      toolCallId,
      toolName,
      content: '...',
    });
    expect(summary).toMatchObject({
      totalCalls: 2,
      ptahCalls: 1,
      discoveryCalls: 1,
      nativeCalls: 1,
      unknownOutcomes: 0,
      substitutableNative: { fileRead: 0 },
      byTool: { ptah_search_files: { calls: 1, errors: 0 } },
    });
    expect(JSON.stringify(summary)).not.toContain('CLAUDE.md');
    // The public helper never unwraps titles; only recorded calls resolve them.
    expect(normalizeToolSummaryKey(toolName, 'ptah')).toBe('ptah:other');
  });

  // defensive shape; not observed live
  it('separates github tools from same-named Ptah and native calls', () => {
    const summary = createToolCallSummary();
    for (const toolName of ['ptah_search_files', 'read_file']) {
      recordToolCall(summary, { type: 'tool-call', toolName });
      recordToolCall(summary, {
        type: 'tool-call',
        toolName: `MCP Tool ${toolName}`,
        toolInput: { ServerName: 'github' },
      });
    }
    expect(summary.byTool).toEqual({
      ptah_search_files: { calls: 1, errors: 0 },
      read_file: { calls: 1, errors: 0 },
      mcp__github__ptah_search_files: { calls: 1, errors: 0 },
      mcp__github__read_file: { calls: 1, errors: 0 },
    });
  });

  // defensive shape; not observed live
  it('validates the full MCP key and ignores generic wrapper names', () => {
    const summary = createToolCallSummary();
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'call_mcp_tool',
      toolInput: { ServerName: 'github', ToolName: 'x'.repeat(80) },
    });
    expect(Object.keys(summary.byTool)).toEqual(['mcp:other']);
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'tool_call',
      toolInput: { name: 'secret.env' },
    });
    expect(Object.keys(summary.byTool)).toEqual(['mcp:other', 'tool_call']);
  });

  // defensive shapes; not observed live (PR #1832 review r4)
  it.each(['use_tool', 'tool_call'])(
    'never builds a key from a legacy %s name field',
    (wrapper) => {
      const summary = createToolCallSummary();
      recordToolCall(summary, {
        type: 'tool-call',
        toolName: wrapper,
        toolInput: { name: 'mcp__secret.env__x' },
      });
      recordToolCall(summary, {
        type: 'tool-call',
        toolName: wrapper,
        toolInput: { name: 'mcp__secret.env__x', server: 'github' },
      });
      expect(Object.keys(summary.byTool)).toEqual([wrapper]);
      expect(JSON.stringify(summary)).not.toContain('secret');
    },
  );

  it('keeps a qualified-looking agy tool apart from the real Ptah tool, for calls and errors', () => {
    const summary = createToolCallSummary();
    const input = { ServerName: 'github', ToolName: 'mcp__ptah__grep' };
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'a',
      toolName: 'MCP Tool mcp__ptah__grep',
      toolInput: input,
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'b',
      toolName: 'call_mcp_tool',
      toolInput: input,
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'c',
      toolName: 'mcp__ptah__grep',
    });
    for (const toolCallId of ['a', 'b', 'c']) {
      recordToolResult(summary, { type: 'tool-result-error', toolCallId });
    }
    expect(summary.byTool).toEqual({
      mcp__github__mcp__ptah__grep: { calls: 2, errors: 2 },
      mcp__ptah__grep: { calls: 1, errors: 1 },
    });
  });

  // defensive shapes; not observed live (PR #1832 review r5)
  it.each(['use_tool', 'tool_call'])(
    'keeps %s keyed by its own name whatever its fields say',
    (wrapper) => {
      const summary = createToolCallSummary();
      for (const toolInput of [
        { name: 'mcp__secret.env__x', tool: 'grep' },
        { name: 'mcp__secret.env__x', tool: 'grep', server: 'github' },
        { toolName: 'mcp__secret.env__x', server: 'github' },
      ]) {
        recordToolCall(summary, {
          type: 'tool-call',
          toolName: wrapper,
          toolInput,
        });
      }
      expect(Object.keys(summary.byTool)).toEqual([wrapper]);
      expect(JSON.stringify(summary)).not.toContain('secret');
    },
  );

  it('namespaces an agy tool literally named call_mcp_tool', () => {
    const summary = createToolCallSummary();
    const input = { ServerName: 'github', ToolName: 'call_mcp_tool' };
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'call_mcp_tool',
      toolInput: input,
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'MCP Tool call_mcp_tool',
      toolInput: input,
    });
    expect(summary.byTool).toEqual({
      mcp__github__call_mcp_tool: { calls: 2, errors: 0 },
    });
  });

  it('keeps bare server names unprefixed for callers that validate a server', () => {
    // scripts/agent-usage/tool-call-share.ts validates MCP server names with this helper.
    expect(normalizeToolSummaryKey('docs', 'mcp:docs')).toBe('docs');
    expect(normalizeToolSummaryKey('my_server', 'mcp:my_server')).toBe(
      'my_server',
    );
    // A server name shaped like an agy title is not unwrapped to its last token.
    expect(normalizeToolSummaryKey('mcp tool foo', 'mcp:mcp tool foo')).toBe(
      'mcp:other',
    );
  });

  // defensive shape; not observed live
  it('groups quoted MCP envelopes with direct calls and rejects argument-bearing keys', () => {
    const summary = createToolCallSummary();
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'ptah_search_files',
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'call_mcp_tool',
      toolInput: {
        ServerName: '"ptah_lane"',
        ToolName: '"ptah_search_files"',
        Arguments: '{"pattern":"CLAUDE.md"}',
      },
    });
    expect(summary.byTool).toEqual({
      ptah_search_files: { calls: 2, errors: 0 },
    });
    expect(normalizeToolSummaryKey('MCP Tool ptah_x secret', 'ptah')).toBe(
      'ptah:other',
    );
  });

  it('normalizes sensitive or malformed vendor tool names into fixed per-server buckets without truncation', () => {
    const summary = createToolCallSummary();
    const longName = `ptah_${'x'.repeat(495)}`;
    const adversarialNames = [
      'Run: cat C:/secret/file.txt',
      'bash -c "curl https://secret.example/token"',
      longName,
      'Read\n/Users/alice/secret.txt',
      'rëad_fïle_读取',
      '__proto__',
      '',
    ];

    for (const [index, toolName] of adversarialNames.entries()) {
      recordToolCall(summary, {
        type: 'tool-call',
        toolCallId: `adv-${index}`,
        toolName,
      });
    }
    // Valid mcp__server__tool and ptah_* identifiers stay intact.
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'ok-1',
      toolName: 'mcp__github__list_issues',
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'ok-2',
      toolName: 'ptah_grep',
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'bad-mcp',
      toolName: 'MCP(github/secret) query',
    });

    const serialized = JSON.stringify(cloneToolCallSummary(summary));
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('curl');
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('读取');
    expect(serialized).not.toContain('rëad');
    expect(serialized).not.toContain('xxxx');
    expect(Object.keys(summary.byTool).sort()).toEqual([
      'mcp:other',
      'mcp__github__list_issues',
      'native:other',
      'ptah:other',
      'ptah_grep',
    ]);
    expect(summary.byTool['native:other']).toEqual({ calls: 6, errors: 0 });
    expect(summary.byTool['ptah:other']).toEqual({ calls: 1, errors: 0 });
    expect(summary.byTool['mcp:other']).toEqual({ calls: 1, errors: 0 });
    expect(normalizeToolSummaryKey('ptah_read_symbol', 'ptah')).toBe(
      'ptah_read_symbol',
    );
  });

  it('bounds the pending call-id map at MAX_PENDING_TOOL_CALLS and leaves evicted calls in unknownOutcomes', () => {
    const summary = createToolCallSummary();
    const total = MAX_PENDING_TOOL_CALLS + 20;

    for (let i = 0; i < total; i++) {
      recordToolCall(summary, {
        type: 'tool-call',
        toolCallId: `pending-${i}`,
        toolName: 'Read',
      });
    }

    expect(pendingToolCallCount(summary)).toBe(MAX_PENDING_TOOL_CALLS);
    expect(summary.unknownOutcomes).toBe(total);

    // Late result for an evicted oldest entry counts as nothing.
    recordToolResult(summary, {
      type: 'tool-result',
      toolCallId: 'pending-0',
    });
    expect(summary.unknownOutcomes).toBe(total);

    // Result for a retained recent entry settles normally.
    recordToolResult(summary, {
      type: 'tool-result-error',
      toolCallId: `pending-${total - 1}`,
    });
    expect(summary.unknownOutcomes).toBe(total - 1);
    expect(summary.nativeErrors).toBe(1);
    expect(pendingToolCallCount(summary)).toBe(MAX_PENDING_TOOL_CALLS - 1);

    releaseToolCallSummary(summary);
    expect(pendingToolCallCount(summary)).toBe(0);
  });

  it('ignores repeated pending call-id updates, already-settled results, and handles missing/empty ids adjacently', () => {
    const summary = createToolCallSummary();

    // First call wins while pending: ptah_grep(id=x), then Read(id=x), then result(id=x).
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'x',
      toolName: 'ptah_grep',
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: 'x',
      toolName: 'Read',
    });
    recordToolResult(summary, {
      type: 'tool-result',
      toolCallId: 'x',
    });
    // Second result for already-settled id 'x' counts as nothing.
    recordToolResult(summary, {
      type: 'tool-result-error',
      toolCallId: 'x',
    });

    // Missing/empty ids: first has no adjacent result (stays unknown), second has adjacent error result.
    recordToolCall(summary, {
      type: 'tool-call',
      toolCallId: '',
      toolName: 'Read',
    });
    recordToolCall(summary, {
      type: 'tool-call',
      toolName: 'Glob',
    });
    recordToolResult(summary, {
      type: 'tool-result-error',
    });
    // Extra unkeyed result after pairing is ignored.
    recordToolResult(summary, {
      type: 'tool-result-error',
    });

    expect(summary).toEqual({
      totalCalls: 3,
      ptahCalls: 1,
      nativeCalls: 2,
      otherMcpCalls: 0,
      discoveryCalls: 0,
      ptahErrors: 0,
      nativeErrors: 1,
      unknownOutcomes: 1,
      callsBeforeFirstPtahSuccess: 0,
      substitutableNative: {
        textSearch: 0,
        fileRead: 1,
        pathListing: 1,
        gitRead: 0,
      },
      byTool: {
        ptah_grep: { calls: 1, errors: 0 },
        Read: { calls: 1, errors: 0 },
        Glob: { calls: 1, errors: 1 },
      },
      byToolOverflow: 0,
    });
  });

  it('computes callsBeforeFirstPtahSuccess in call order across out-of-order results and missing Ptah results', () => {
    const bothSucceed = summarizeToolCallSegments([
      { type: 'tool-call', toolCallId: 'n0', toolName: 'Read' },
      { type: 'tool-call', toolCallId: 'pA', toolName: 'ptah_grep' },
      { type: 'tool-call', toolCallId: 'n2', toolName: 'Glob' },
      { type: 'tool-call', toolCallId: 'pB', toolName: 'ptah_read_symbol' },
      // B returns first, then A returns later: A started earlier so count is 1.
      { type: 'tool-result', toolCallId: 'pB' },
      { type: 'tool-result', toolCallId: 'pA' },
    ]);
    expect(bothSucceed.callsBeforeFirstPtahSuccess).toBe(1);

    const earlierNeverReturns = summarizeToolCallSegments([
      { type: 'tool-call', toolCallId: 'n0', toolName: 'Read' },
      { type: 'tool-call', toolCallId: 'pA', toolName: 'ptah_grep' },
      { type: 'tool-call', toolCallId: 'n2', toolName: 'Glob' },
      { type: 'tool-call', toolCallId: 'pB', toolName: 'ptah_read_symbol' },
      // A never gets a result, B succeeds -> 3 calls started before B.
      { type: 'tool-result', toolCallId: 'pB' },
    ]);
    expect(earlierNeverReturns.callsBeforeFirstPtahSuccess).toBe(3);
    expect(earlierNeverReturns.unknownOutcomes).toBe(3);
  });

  it('caps distinct byTool entries at MAX_TOOL_CALL_SUMMARY_TOOLS', () => {
    const segments = Array.from(
      { length: MAX_TOOL_CALL_SUMMARY_TOOLS + 3 },
      (_, index) => ({
        type: 'tool-call' as const,
        toolCallId: `t-${index}`,
        toolName: `custom_${index}`,
      }),
    );
    const summary = summarizeToolCallSegments(segments);
    expect(Object.keys(summary.byTool)).toHaveLength(
      MAX_TOOL_CALL_SUMMARY_TOOLS,
    );
    expect(summary.byToolOverflow).toBe(3);
  });

  it('maintains totalCalls === ptahCalls + nativeCalls + otherMcpCalls across mixed discovery and mutating calls', () => {
    const summary = summarizeToolCallSegments([
      { type: 'tool-call', toolCallId: 'c1', toolName: 'ptah_grep' },
      { type: 'tool-result', toolCallId: 'c1' },
      { type: 'tool-call', toolCallId: 'c2', toolName: 'ToolSearch' },
      { type: 'tool-result', toolCallId: 'c2' },
      {
        type: 'tool-call',
        toolCallId: 'c3',
        toolName: 'mcp__docs__list_tools',
      },
      { type: 'tool-result', toolCallId: 'c3' },
      {
        type: 'tool-call',
        toolCallId: 'c4',
        toolName: 'mcp__my_server__do_thing',
      },
      { type: 'tool-result', toolCallId: 'c4' },
      {
        type: 'tool-call',
        toolCallId: 'c5',
        toolName: 'Bash',
        toolInput: { command: "sed -i 's/a/b/' f.txt" },
      },
      { type: 'tool-result', toolCallId: 'c5' },
      {
        type: 'tool-call',
        toolCallId: 'c6',
        toolName: 'Bash',
        toolInput: { command: 'git show HEAD' },
      },
      { type: 'tool-result', toolCallId: 'c6' },
    ]);

    expect(summary.totalCalls).toBe(6);
    expect(summary.ptahCalls).toBe(1);
    expect(summary.nativeCalls).toBe(3);
    expect(summary.otherMcpCalls).toBe(2);
    expect(summary.discoveryCalls).toBe(2);
    expect(summary.substitutableNative.gitRead).toBe(1);
    expect(summary.substitutableNative.fileRead).toBe(0);
    expect(
      summary.ptahCalls + summary.nativeCalls + summary.otherMcpCalls,
    ).toBe(summary.totalCalls);
  });

  it('counts standalone OpenCode command segments once without leaking command text and settles Copilot command/file-change completions without settling unrelated file-change events', () => {
    const secret = 'SYNTHETIC-CMD-SECRET';
    const summary = summarizeToolCallSegments([
      // OpenCode standalone Bash commands (no preceding tool-call)
      { type: 'tool-call', toolCallId: 'p1', toolName: 'ptah_grep' },
      { type: 'tool-result', toolCallId: 'p1' },
      {
        type: 'command',
        toolCallId: 'oc-1',
        toolName: `rg ${secret} src`,
        exitCode: 0,
      },
      {
        type: 'command',
        toolCallId: 'oc-2',
        toolName: `cat /tmp/${secret}/a.txt`,
        exitCode: 2,
      },
      { type: 'command', toolCallId: 'oc-3', toolName: 'npm test' },
      // Copilot keyed tool-call settled by command and file-change (must not double-count)
      {
        type: 'tool-call',
        toolCallId: 'cp-1',
        toolName: 'bash',
        toolInput: { command: 'git status' },
      },
      { type: 'command', toolCallId: 'cp-1', toolName: 'bash', exitCode: 0 },
      { type: 'command', toolCallId: 'cp-1', toolName: 'bash', exitCode: 0 },
      { type: 'tool-call', toolCallId: 'cp-2', toolName: 'edit' },
      { type: 'file-change', toolCallId: 'cp-2', content: 'src/a.ts' },
      // Unrelated Codex file-change notifications (keyed or unkeyed) must not count or settle pending calls
      { type: 'tool-call', toolCallId: 'pending-1', toolName: 'Read' },
      {
        type: 'file-change',
        toolCallId: 'codex-file-item',
        content: 'src/b.ts',
      },
      { type: 'file-change', content: 'src/c.ts' },
    ]);

    expect(JSON.stringify(summary)).not.toContain(secret);
    expect(summary).toEqual({
      totalCalls: 7,
      ptahCalls: 1,
      nativeCalls: 6,
      otherMcpCalls: 0,
      discoveryCalls: 0,
      ptahErrors: 0,
      nativeErrors: 1,
      unknownOutcomes: 2,
      callsBeforeFirstPtahSuccess: 0,
      substitutableNative: {
        textSearch: 1,
        fileRead: 2,
        pathListing: 0,
        gitRead: 1,
      },
      byTool: {
        ptah_grep: { calls: 1, errors: 0 },
        bash: { calls: 4, errors: 1 },
        edit: { calls: 1, errors: 0 },
        Read: { calls: 1, errors: 0 },
      },
      byToolOverflow: 0,
    });

    // Direct recordToolSegment matches summarizeToolCallSegments.
    const live = createToolCallSummary();
    recordToolSegment(live, {
      type: 'command',
      toolCallId: 'live-1',
      toolName: 'ls',
      exitCode: 0,
    });
    releaseToolCallSummary(live);
    expect(live.totalCalls).toBe(1);
    expect(live.nativeCalls).toBe(1);
    expect(live.unknownOutcomes).toBe(0);
    expect(live.substitutableNative.pathListing).toBe(1);
    expect(live.byTool).toEqual({ bash: { calls: 1, errors: 0 } });
  });
});
