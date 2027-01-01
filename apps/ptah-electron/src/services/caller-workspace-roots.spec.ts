import { runWithMcpRequestContext } from '@ptah-extension/vscode-lm-tools';
import { callerWorkspaceRoots } from './caller-workspace-roots';

describe('callerWorkspaceRoots', () => {
  const lookup = (sessionId: string): string | undefined =>
    sessionId === 'sess-1' ? '/recorded/session-root' : undefined;

  it('is empty off an MCP call', () => {
    expect(callerWorkspaceRoots(lookup)).toEqual([]);
  });

  it('holds the workspace the host recorded for the calling session', () => {
    expect(
      runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
        callerWorkspaceRoots(lookup),
      ),
    ).toEqual(['/recorded/session-root']);
  });

  it('holds the root bound to the caller agent credential', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerAgentId: 'agent-1',
          validatedSpawnRoot: '/lanes/attempt-1',
          callerBinding: {
            kind: 'agent',
            agentId: 'agent-1',
            workspaceRoot: '/lanes/attempt-1',
            capability: 'read-only',
          },
        },
        () => callerWorkspaceRoots(undefined),
      ),
    ).toEqual(['/lanes/attempt-1']);
  });

  it('never holds a root the caller declared only in its URL', () => {
    expect(
      runWithMcpRequestContext(
        {
          callerWorkspaceRoot: '/lanes/attempt-1',
          callerBinding: {
            kind: 'session',
            sessionId: 'sess-2',
            workspaceRoot: '/lanes/attempt-1',
            capability: 'privileged',
          },
        },
        () => callerWorkspaceRoots(lookup),
      ),
    ).toEqual([]);
  });

  it('skips the session lookup before the session manager is registered', () => {
    expect(
      runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
        callerWorkspaceRoots(undefined),
      ),
    ).toEqual([]);
  });
});
