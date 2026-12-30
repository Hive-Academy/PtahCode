import type { McpCallerBinding } from '@ptah-extension/platform-core';
import {
  DEFAULT_NO_REVIEW_SURFACE_MESSAGE,
  DEFAULT_RESTRICTED_SESSION_MESSAGE,
  checkAgentProposalCaller,
  type AgentProposalCallerGateInput,
} from './agent-proposal-caller-gate';

const PRIVILEGED_TOP_LEVEL: AgentProposalCallerGateInput = {
  sessionId: 'tab-1',
  binding: {
    kind: 'session',
    sessionId: 'tab-1',
    capability: 'privileged',
    workspaceRoot: '/repo/ws',
  },
  capability: 'privileged',
  workspaceRoot: '/repo/ws',
  isChildSession: () => false,
  resolveParentSessionId: () => null,
  isRestrictedSession: async () => false,
};

describe('agent-proposal-caller-gate', () => {
  it('allows a privileged top-level interactive chat session and returns rootSessionId, sessionKind, sessionTitle, and workspaceRoot', async () => {
    const result = await checkAgentProposalCaller({
      ...PRIVILEGED_TOP_LEVEL,
      resolveSessionTitle: () => '  Main Chat  ',
    });
    expect(result).toEqual({
      ok: true,
      sessionId: 'tab-1',
      rootSessionId: 'tab-1',
      sessionKind: 'top-level',
      sessionTitle: 'Main Chat',
      workspaceRoot: '/repo/ws',
    });

    const nullFieldsResult = await checkAgentProposalCaller({
      ...PRIVILEGED_TOP_LEVEL,
      workspaceRoot: '   ',
      resolveSessionTitle: () => '   ',
    });
    expect(nullFieldsResult).toEqual({
      ok: true,
      sessionId: 'tab-1',
      rootSessionId: 'tab-1',
      sessionKind: 'top-level',
      sessionTitle: null,
      workspaceRoot: null,
    });
  });

  it('allows an in-process privileged call with sessionId when binding is absent', async () => {
    const result = await checkAgentProposalCaller({
      sessionId: '  tab-inproc  ',
      capability: 'privileged',
      workspaceRoot: '/repo/inproc',
      resolveParentSessionId: () => null,
      isRestrictedSession: async () => false,
    });
    expect(result).toEqual({
      ok: true,
      sessionId: 'tab-inproc',
      rootSessionId: 'tab-inproc',
      sessionKind: 'top-level',
      sessionTitle: null,
      workspaceRoot: '/repo/inproc',
    });
  });

  describe('ordinary child sessions and rootSessionId tree resolution', () => {
    it('allows an ordinary child session and resolves rootSessionId across a multi-level parent tree', async () => {
      const parentLinks: Record<string, string | null> = {
        'grandchild-tab': 'child-tab',
        'child-tab': 'root-tab',
        'root-tab': null,
      };
      const isRestrictedSession = jest.fn(async () => false);
      const result = await checkAgentProposalCaller({
        sessionId: 'grandchild-tab',
        binding: {
          kind: 'session',
          sessionId: 'grandchild-tab',
          capability: 'privileged',
          workspaceRoot: '/repo/ws',
        },
        capability: 'privileged',
        workspaceRoot: '/repo/ws',
        isChildSession: (id) => id === 'grandchild-tab' || id === 'child-tab',
        resolveParentSessionId: (id) => parentLinks[id] ?? null,
        resolveSessionTitle: (id) =>
          id === 'grandchild-tab' ? 'Research Sub-Tab' : 'Root Tab',
        isRestrictedSession,
      });

      expect(result).toEqual({
        ok: true,
        sessionId: 'grandchild-tab',
        rootSessionId: 'root-tab',
        sessionKind: 'child',
        sessionTitle: 'Research Sub-Tab',
        workspaceRoot: '/repo/ws',
      });
      expect(isRestrictedSession).toHaveBeenCalledWith('grandchild-tab');
      expect(isRestrictedSession).toHaveBeenCalledWith('child-tab');
      expect(isRestrictedSession).toHaveBeenCalledWith('root-tab');
    });

    it('marks sessionKind as child from parent link even when isChildSession was false or omitted', async () => {
      const result = await checkAgentProposalCaller({
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'child-tab-9',
        binding: {
          kind: 'session',
          sessionId: 'child-tab-9',
          capability: 'privileged',
          workspaceRoot: '/repo/ws',
        },
        isChildSession: undefined,
        resolveParentSessionId: (id) =>
          id === 'child-tab-9' ? 'top-parent-1' : null,
      });

      expect(result).toEqual({
        ok: true,
        sessionId: 'child-tab-9',
        rootSessionId: 'top-parent-1',
        sessionKind: 'child',
        sessionTitle: null,
        workspaceRoot: '/repo/ws',
      });
    });

    it('refuses a known child session whose parent link is unavailable', async () => {
      const result = await checkAgentProposalCaller({
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'resumed-child-1',
        binding: {
          kind: 'session',
          sessionId: 'resumed-child-1',
          capability: 'privileged',
          workspaceRoot: '/repo/ws',
        },
        isChildSession: (id) => id === 'resumed-child-1',
        resolveParentSessionId: () => null,
        sessionTitle: 'Restored Child',
      });

      expect(result).toEqual({
        ok: false,
        code: 'NO_REVIEW_SURFACE',
        message: DEFAULT_NO_REVIEW_SURFACE_MESSAGE,
      });
    });

    it('refuses every caller when the host gives no parent lookup', async () => {
      const result = await checkAgentProposalCaller({
        ...PRIVILEGED_TOP_LEVEL,
        resolveParentSessionId: undefined,
      });

      expect(result).toEqual({
        ok: false,
        code: 'NO_REVIEW_SURFACE',
        message: DEFAULT_NO_REVIEW_SURFACE_MESSAGE,
      });
    });

    it('fails closed with BOT_SESSION_REFUSED for a child of a restricted session (directly or via root)', async () => {
      const directBotChild = await checkAgentProposalCaller({
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'bot-child-direct',
        binding: {
          kind: 'session',
          sessionId: 'bot-child-direct',
          capability: 'privileged',
        },
        isChildSession: () => true,
        resolveParentSessionId: () => 'top-unknown',
        isRestrictedSession: async (id) => id === 'bot-child-direct',
      });
      expect(directBotChild).toEqual({
        ok: false,
        code: 'BOT_SESSION_REFUSED',
        message: DEFAULT_RESTRICTED_SESSION_MESSAGE,
      });

      const ancestorBotChild = await checkAgentProposalCaller({
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'nested-child',
        binding: {
          kind: 'session',
          sessionId: 'nested-child',
          capability: 'privileged',
        },
        isChildSession: () => true,
        resolveParentSessionId: (id) =>
          id === 'nested-child'
            ? 'mid-child'
            : id === 'mid-child'
              ? 'bot-root'
              : null,
        isRestrictedSession: async (id) => id === 'bot-root',
      });
      expect(ancestorBotChild).toEqual({
        ok: false,
        code: 'BOT_SESSION_REFUSED',
        message: DEFAULT_RESTRICTED_SESSION_MESSAGE,
      });
    });
  });

  it.each<[string, AgentProposalCallerGateInput]>([
    [
      'limited read-only capability',
      {
        ...PRIVILEGED_TOP_LEVEL,
        capability: 'read-only',
        binding: {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'read-only',
        },
      },
    ],
    [
      'limited lane-report capability',
      {
        ...PRIVILEGED_TOP_LEVEL,
        capability: 'lane-report',
        binding: {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'lane-report',
        },
      },
    ],
    [
      'privileged capability in input but read-only in binding',
      {
        ...PRIVILEGED_TOP_LEVEL,
        capability: 'privileged',
        binding: {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'read-only',
        },
      },
    ],
    [
      'CLI lane via agent binding',
      {
        ...PRIVILEGED_TOP_LEVEL,
        agentId: 'lane-1',
        binding: {
          kind: 'agent',
          agentId: 'lane-1',
          capability: 'privileged',
        },
      },
    ],
    [
      'CLI lane via agentId without agent binding',
      {
        ...PRIVILEGED_TOP_LEVEL,
        agentId: 'claude-lane-2',
      },
    ],
    [
      'gateway gw- session in binding and context',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'gw-discord-1',
        binding: {
          kind: 'session',
          sessionId: 'gw-discord-1',
          capability: 'privileged',
        },
      },
    ],
    [
      'gateway gw- session without binding',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'gw-telegram-9',
        binding: undefined,
      },
    ],
    [
      'child of gateway gw- root session',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'child-of-gw',
        binding: {
          kind: 'session',
          sessionId: 'child-of-gw',
          capability: 'privileged',
        },
        isChildSession: () => true,
        resolveParentSessionId: () => 'gw-root-1',
      },
    ],
    [
      'child session check returns non-boolean (fail closed)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        isChildSession: (() => undefined) as unknown as (id: string) => boolean,
      },
    ],
    [
      'child session check throws (fail closed)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        isChildSession: () => {
          throw new Error('spawner unavailable');
        },
      },
    ],
    [
      'parent lookup throws (fail closed)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        resolveParentSessionId: () => {
          throw new Error('metadata store crashed');
        },
      },
    ],
    [
      'parent lookup forms a cycle (fail closed)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        resolveParentSessionId: (id) => (id === 'tab-1' ? 'tab-2' : 'tab-1'),
      },
    ],
    [
      'session title lookup throws (fail closed)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        resolveSessionTitle: () => {
          throw new Error('title store unavailable');
        },
      },
    ],
    [
      'missing session id (anonymous)',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: undefined,
        binding: undefined,
      },
    ],
    [
      'whitespace session id',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: '   ',
        binding: {
          kind: 'session',
          sessionId: '   ',
          capability: 'privileged',
        },
      },
    ],
    [
      'workspace binding without session',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: undefined,
        binding: {
          kind: 'workspace',
          workspaceRoot: '/repo/ws',
          capability: 'privileged',
        } satisfies McpCallerBinding,
      },
    ],
    [
      'home binding without session',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: undefined,
        binding: {
          kind: 'home',
          capability: 'privileged',
        },
      },
    ],
    [
      'internal-query binding without session',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: undefined,
        binding: {
          kind: 'internal-query',
          workspaceRoot: '/repo/ws',
          capability: 'privileged',
        },
      },
    ],
    [
      'mismatched URL sessionId and binding sessionId',
      {
        ...PRIVILEGED_TOP_LEVEL,
        sessionId: 'other-tab',
        binding: {
          kind: 'session',
          sessionId: 'tab-1',
          capability: 'privileged',
        },
      },
    ],
  ])('refuses %s with NO_REVIEW_SURFACE', async (_label, input) => {
    const logger = { warn: jest.fn() };
    const result = await checkAgentProposalCaller({ ...input, logger });
    expect(result).toEqual({
      ok: false,
      code: 'NO_REVIEW_SURFACE',
      message: DEFAULT_NO_REVIEW_SURFACE_MESSAGE,
    });
  });

  it('refuses restricted session, non-boolean result, absent probe, or throwing probe with BOT_SESSION_REFUSED', async () => {
    const logger = { warn: jest.fn() };
    const cases: AgentProposalCallerGateInput[] = [
      { ...PRIVILEGED_TOP_LEVEL, isRestrictedSession: async () => true },
      {
        ...PRIVILEGED_TOP_LEVEL,
        isRestrictedSession: (() => undefined) as unknown as (
          id: string,
        ) => Promise<boolean>,
      },
      { ...PRIVILEGED_TOP_LEVEL, isRestrictedSession: undefined },
      {
        ...PRIVILEGED_TOP_LEVEL,
        isRestrictedSession: async () => {
          throw new Error('probe db error');
        },
      },
    ];

    for (const testInput of cases) {
      const result = await checkAgentProposalCaller({ ...testInput, logger });
      expect(result).toEqual({
        ok: false,
        code: 'BOT_SESSION_REFUSED',
        message: DEFAULT_RESTRICTED_SESSION_MESSAGE,
      });
    }
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('uses custom caller messages when provided', async () => {
    const noSurface = await checkAgentProposalCaller({
      ...PRIVILEGED_TOP_LEVEL,
      sessionId: 'gw-1',
      binding: { kind: 'session', sessionId: 'gw-1', capability: 'privileged' },
      messages: {
        noReviewSurface: 'Custom no surface',
        restrictedSession: 'Custom restricted',
      },
    });
    expect(noSurface).toEqual({
      ok: false,
      code: 'NO_REVIEW_SURFACE',
      message: 'Custom no surface',
    });

    const restricted = await checkAgentProposalCaller({
      ...PRIVILEGED_TOP_LEVEL,
      isRestrictedSession: async () => true,
      messages: {
        noReviewSurface: 'Custom no surface',
        restrictedSession: 'Custom restricted',
      },
    });
    expect(restricted).toEqual({
      ok: false,
      code: 'BOT_SESSION_REFUSED',
      message: 'Custom restricted',
    });
  });
});
