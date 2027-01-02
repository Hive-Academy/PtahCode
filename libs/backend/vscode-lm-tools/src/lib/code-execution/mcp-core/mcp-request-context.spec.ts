/**
 * Specs for the MCP request-scoped context (AsyncLocalStorage).
 *
 * The critical property is CONCURRENCY ISOLATION: two overlapping tool calls
 * from different sessions must each see their own caller id, never each
 * other's. This is what makes per-request workspace resolution safe when
 * multiple workspaces run agents at the same time.
 */

import {
  runWithMcpRequestContext,
  getCallerToolProfile,
  getCallerAgentId,
  getCallerSessionId,
  getCallerReadRoots,
  getCallerSpawnRoot,
  getCallerWorkspaceRoot,
  isMcpRequestInFlight,
  getRequestAbortSignal,
} from './mcp-request-context';

describe('mcp-request-context', () => {
  it('exposes the caller session id inside the context', () => {
    const seen = runWithMcpRequestContext({ callerSessionId: 'sess-A' }, () =>
      getCallerSessionId(),
    );
    expect(seen).toBe('sess-A');
  });

  it('returns undefined outside any context', () => {
    expect(getCallerSessionId()).toBeUndefined();
  });

  it('propagates the caller id across awaits within the same context', async () => {
    const seen = await runWithMcpRequestContext(
      { callerSessionId: 'sess-A' },
      async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 1));
        return getCallerSessionId();
      },
    );
    expect(seen).toBe('sess-A');
  });

  it('isolates concurrent contexts from different sessions', async () => {
    const observe = (
      id: string,
      delayMs: number,
    ): Promise<string | undefined> =>
      runWithMcpRequestContext({ callerSessionId: id }, async () => {
        // Interleave: yield so both contexts are in flight simultaneously.
        await new Promise((r) => setTimeout(r, delayMs));
        return getCallerSessionId();
      });

    const [a, b] = await Promise.all([
      observe('sess-A', 5),
      observe('sess-B', 1),
    ]);

    expect(a).toBe('sess-A');
    expect(b).toBe('sess-B');
  });

  it('does not leak context after the callback settles', async () => {
    await runWithMcpRequestContext({ callerSessionId: 'sess-A' }, async () => {
      await Promise.resolve();
    });
    expect(getCallerSessionId()).toBeUndefined();
  });

  it('exposes the caller workspace root inside the context', () => {
    const seen = runWithMcpRequestContext(
      { callerWorkspaceRoot: 'D:\\projects\\ptah-extension' },
      () => getCallerWorkspaceRoot(),
    );
    expect(seen).toBe('D:\\projects\\ptah-extension');
  });

  it('returns undefined workspace root outside any context', () => {
    expect(getCallerWorkspaceRoot()).toBeUndefined();
  });

  it('carries session id and workspace root in the same context independently', () => {
    const seen = runWithMcpRequestContext(
      { callerSessionId: 'sess-A', callerWorkspaceRoot: 'D:\\ws-A' },
      () => ({
        session: getCallerSessionId(),
        workspace: getCallerWorkspaceRoot(),
      }),
    );
    expect(seen).toEqual({ session: 'sess-A', workspace: 'D:\\ws-A' });
  });

  it('isolates concurrent workspace roots from different callers', async () => {
    const observe = (
      root: string,
      delayMs: number,
    ): Promise<string | undefined> =>
      runWithMcpRequestContext({ callerWorkspaceRoot: root }, async () => {
        await new Promise((r) => setTimeout(r, delayMs));
        return getCallerWorkspaceRoot();
      });

    const [a, b] = await Promise.all([
      observe('D:\\ws-A', 5),
      observe('D:\\ws-B', 1),
    ]);

    expect(a).toBe('D:\\ws-A');
    expect(b).toBe('D:\\ws-B');
  });

  describe('getCallerAgentId', () => {
    it('exposes the caller agent id inside the context', () => {
      expect(
        runWithMcpRequestContext({ callerAgentId: 'agent-7' }, () =>
          getCallerAgentId(),
        ),
      ).toBe('agent-7');
    });

    it('returns undefined outside any context', () => {
      expect(getCallerAgentId()).toBeUndefined();
    });

    it('returns undefined in a context that named no agent', () => {
      expect(
        runWithMcpRequestContext(
          { callerSessionId: 'sess-A', callerWorkspaceRoot: 'D:\\ws-A' },
          () => getCallerAgentId(),
        ),
      ).toBeUndefined();
    });

    it('carries the agent id beside the other fields independently', () => {
      const seen = runWithMcpRequestContext(
        { callerAgentId: 'agent-7', callerWorkspaceRoot: 'D:\\ws-A' },
        () => ({
          agent: getCallerAgentId(),
          session: getCallerSessionId(),
          workspace: getCallerWorkspaceRoot(),
        }),
      );
      expect(seen).toEqual({
        agent: 'agent-7',
        session: undefined,
        workspace: 'D:\\ws-A',
      });
    });

    it('isolates concurrent agent ids and does not leak after settling', async () => {
      const observe = (
        id: string,
        delayMs: number,
      ): Promise<string | undefined> =>
        runWithMcpRequestContext({ callerAgentId: id }, async () => {
          await new Promise((r) => setTimeout(r, delayMs));
          return getCallerAgentId();
        });

      const [a, b] = await Promise.all([
        observe('agent-A', 5),
        observe('agent-B', 1),
      ]);

      expect(a).toBe('agent-A');
      expect(b).toBe('agent-B');
      expect(getCallerAgentId()).toBeUndefined();
    });
  });

  describe('isMcpRequestInFlight', () => {
    it('is false outside any context — a watcher, webview RPC or internal call', () => {
      expect(isMcpRequestInFlight()).toBe(false);
    });

    it('is true for an ANONYMOUS tool call — the empty context still binds a store', () => {
      expect(runWithMcpRequestContext({}, () => isMcpRequestInFlight())).toBe(
        true,
      );
    });

    it('is true for an identified tool call', () => {
      expect(
        runWithMcpRequestContext({ callerSessionId: 'sess-A' }, () =>
          isMcpRequestInFlight(),
        ),
      ).toBe(true);
    });

    it('is false again after the call settles', () => {
      runWithMcpRequestContext({}, () => isMcpRequestInFlight());
      expect(isMcpRequestInFlight()).toBe(false);
    });
  });
});

describe('getCallerToolProfile', () => {
  it('defaults to coding outside a context and with an empty context', () => {
    expect(getCallerToolProfile()).toBe('coding');
    expect(runWithMcpRequestContext({}, getCallerToolProfile)).toBe('coding');
  });
  it('carries apps across awaits, isolates overlapping calls and does not leak', async () => {
    const seen = await Promise.all([
      runWithMcpRequestContext({ callerToolProfile: 'apps' }, async () => {
        expect(getCallerToolProfile()).toBe('apps');
        await Promise.resolve();
        return getCallerToolProfile();
      }),
      runWithMcpRequestContext({}, async () => {
        await Promise.resolve();
        return getCallerToolProfile();
      }),
    ]);
    expect(seen).toEqual(['apps', 'coding']);
    expect(getCallerToolProfile()).toBe('coding');
  });
});

describe('getCallerSpawnRoot', () => {
  it('returns the canonical root validated by the dispatcher', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerBinding: {
            kind: 'agent',
            agentId: 'agent-1',
            workspaceRoot: '/lanes/alias',
            capability: 'read-only',
          },
          validatedSpawnRoot: '/lanes/attempt-1',
        },
        () => getCallerSpawnRoot(),
      ),
    ).toBe('/lanes/attempt-1');
  });

  it.each([
    [
      'a session binding',
      {
        kind: 'session' as const,
        sessionId: 's',
        workspaceRoot: '/ws',
        capability: 'privileged' as const,
      },
    ],
    [
      'a workspace binding',
      {
        kind: 'workspace' as const,
        workspaceRoot: '/ws',
        capability: 'read-only' as const,
      },
    ],
    [
      'an agent binding without a root',
      {
        kind: 'agent' as const,
        agentId: 'a',
        capability: 'read-only' as const,
      },
    ],
    [
      'an agent binding with a blank root',
      {
        kind: 'agent' as const,
        agentId: 'a',
        workspaceRoot: '   ',
        capability: 'read-only' as const,
      },
    ],
  ])('is undefined for %s', (_label, callerBinding) => {
    expect(
      runWithMcpRequestContext({ callerBinding }, () => getCallerSpawnRoot()),
    ).toBeUndefined();
  });

  it('is undefined when only the URL declares a workspace root', () => {
    expect(
      runWithMcpRequestContext(
        { callerWorkspaceRoot: '/lanes/attempt-1', callerAgentId: 'agent-1' },
        () => getCallerSpawnRoot(),
      ),
    ).toBeUndefined();
  });

  it('requires host validation even when the URL matches the agent binding', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerWorkspaceRoot: '/lanes/attempt-1',
          callerAgentId: 'agent-1',
          callerBinding: {
            kind: 'agent',
            agentId: 'agent-1',
            workspaceRoot: '/lanes/attempt-1',
            capability: 'read-only',
          },
        },
        () => getCallerSpawnRoot(),
      ),
    ).toBeUndefined();
  });

  it('is undefined outside a tool call', () => {
    expect(getCallerSpawnRoot()).toBeUndefined();
  });
});

describe('getCallerReadRoots', () => {
  it('is empty off an MCP call', () => {
    expect(getCallerReadRoots()).toEqual([]);
  });

  it('holds the workspace recorded for the calling session', () => {
    expect(
      runWithMcpRequestContext(
        { callerSessionId: 's', callerSessionRoot: '/recorded' },
        () => getCallerReadRoots(),
      ),
    ).toEqual(['/recorded']);
  });

  it('holds the validated directory of a lane', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerBinding: {
            kind: 'agent',
            agentId: 'a',
            workspaceRoot: '/lanes/a',
            capability: 'read-only',
          },
          validatedSpawnRoot: '/lanes/a',
        },
        () => getCallerReadRoots(),
      ),
    ).toEqual(['/lanes/a']);
  });

  it('never holds a root the caller only declared', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerSessionId: 's',
          callerWorkspaceRoot: '/declared',
          callerBinding: {
            kind: 'session',
            sessionId: 's',
            workspaceRoot: '/declared',
            capability: 'privileged',
          },
        },
        () => getCallerReadRoots(),
      ),
    ).toEqual([]);
  });
});

describe('getRequestAbortSignal (TASK_2026_614 Task 10.1)', () => {
  it('returns the signal bound for the call, isolated per concurrent call', async () => {
    const a = new AbortController();
    const b = new AbortController();
    const seen = await Promise.all([
      runWithMcpRequestContext({ signal: a.signal }, async () => {
        await new Promise((r) => setImmediate(r));
        return getRequestAbortSignal();
      }),
      runWithMcpRequestContext({ signal: b.signal }, async () =>
        getRequestAbortSignal(),
      ),
    ]);
    expect(seen[0]).toBe(a.signal);
    expect(seen[1]).toBe(b.signal);
  });

  it('is undefined outside a call and when the transport gave none', () => {
    expect(getRequestAbortSignal()).toBeUndefined();
    expect(
      runWithMcpRequestContext({}, () => getRequestAbortSignal()),
    ).toBeUndefined();
  });
});
