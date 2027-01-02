import 'reflect-metadata';
import {
  COMMAND_CENTER_DISALLOWED_TOOLS,
  type BotRunPolicyLookup,
  type SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { BotDelegationCallerAdapter } from './bot-delegation-caller.adapter';
import { ChatSessionCallerCapProvider } from './chat-session-caller-cap.provider';

type CallerRecord = NonNullable<ReturnType<SessionLifecycleManager['find']>>;

const PHASE = {
  version: 1,
  kind: 'implement',
  text: '## Method\nDo.\n\n## Output contract\nWrite.\n\n## Return value\nReturn.\n\n## Refusals\nRefuse.\n\n## Escalation protocol\nAsk.',
  definition: {
    version: 1,
    kind: 'implement',
    input: ['plan'],
    deliverable: ['change'],
    verdict: ['done'],
    acceptanceStep: ['check'],
    requiredCapabilities: ['reasoning'],
    machineCapabilities: [],
    toolProfile: { disallowedTools: ['Bash'], permission: 'allow' },
    discipline: {
      method: 'Do.',
      outputContract: 'Write.',
      returnValue: 'Return.',
      refusals: 'Refuse.',
      escalationProtocol: 'Ask.',
    },
  },
  toolProfile: { disallowedTools: ['Bash'], permission: 'allow' },
};

function makeRecord(overrides: Record<string, unknown> = {}): CallerRecord {
  return {
    tabId: 'tab-1',
    realSessionId: 'sdk-1',
    query: {},
    launchDisallowedTools: [],
    config: {},
    abortController: new AbortController(),
    permissionLevel: 'auto-edit',
    ...overrides,
  } as unknown as CallerRecord;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(input: {
  record?: CallerRecord;
  metadata?: unknown;
  bot?: boolean;
  unattendedId?: string;
  owner?: BotRunPolicyLookup;
  webviews?: string[];
}) {
  let live = input.record;
  let onGenerating: (() => void) | undefined;
  let onRemoved: ((record: CallerRecord) => void) | undefined;
  const get = jest.fn(async () => input.metadata ?? null);
  const lifecycle = {
    find: (id: string) =>
      live && [live.tabId, live.realSessionId].includes(id) ? live : undefined,
    isBotSession: () => input.bot === true,
    onRecordRemoved: (listener: (record: CallerRecord) => void) => {
      onRemoved = listener;
      return () => undefined;
    },
  };
  const provider = new ChatSessionCallerCapProvider({
    lifecycle: () => lifecycle,
    metadata: () => ({ get }) as never,
    unattendedPolicies: () => ({
      get: (id) => (id === input.unattendedId ? ({} as never) : undefined),
    }),
    turnState: {
      generatingSessions: () => [{ sessionId: 'tab-1', since: 1 }],
      onGeneratingChange: (listener) => {
        onGenerating = listener;
        return () => undefined;
      },
    },
    logger: createMockLogger(),
  });
  const port = new BotDelegationCallerAdapter({
    callers: provider,
    botPolicies: { lookup: () => input.owner ?? { kind: 'none' } },
    webviews: { getActiveWebviews: () => input.webviews ?? ['ptah.main'] },
  });
  return {
    provider,
    port,
    get,
    lifecycle,
    startTurn: async () => {
      onGenerating?.();
      await flush();
    },
    end: () => {
      const ended = live;
      live = undefined;
      if (ended) onRemoved?.(ended);
    },
  };
}

describe('ChatSessionCallerCapProvider', () => {
  it('returns the live level and the phase deny list of the launch config', () => {
    const record = makeRecord({ config: { phase: PHASE } });
    const { provider } = setup({ record });
    expect(provider.current('tab-1')).toEqual({
      level: 'auto-edit',
      deny: ['Bash'],
    });
    record.permissionLevel = 'plan';
    expect(provider.current('sdk-1')?.level).toBe('plan');
  });

  it('keeps built-in opt-outs from the caller launch alongside phase restrictions', () => {
    const record = makeRecord({
      config: { phase: PHASE },
      launchDisallowedTools: ['PushNotification', 'Bash'],
    });
    const { provider, port } = setup({ record });
    const deny = ['Bash', 'PushNotification'];
    expect(provider.current('tab-1')?.deny).toEqual(deny);
    expect(port.resolveCaller('sdk-1')).toMatchObject({
      ok: true,
      cap: { deny },
    });
  });

  it('reads the stored phase of a resumed session when its turn starts', async () => {
    const s = setup({ record: makeRecord(), metadata: { phase: PHASE } });
    expect(s.provider.current('tab-1')).toBeUndefined();
    await s.startTurn();
    expect(s.provider.current('tab-1')?.deny).toEqual(['Bash']);
    expect(s.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a damaged phase', { phase: { version: 1 } }],
    ['a lost phase', { phaseState: 'present' }],
  ])('returns undefined for %s', async (_name, metadata) => {
    const s = setup({ record: makeRecord(), metadata });
    await s.startTurn();
    expect(s.provider.current('tab-1')).toBeUndefined();
  });

  it('tries again after a failed metadata read', async () => {
    const s = setup({ record: makeRecord() });
    s.get.mockRejectedValueOnce(new Error('locked'));
    await s.startTurn();
    expect(s.provider.current('tab-1')).toBeUndefined();
    await flush();
    expect(s.provider.current('tab-1')).toEqual({
      level: 'auto-edit',
      deny: [],
    });
  });

  it('denies the question tool of a session whose questions go to a page', async () => {
    const s = setup({
      record: makeRecord({ config: { questionCards: 'page' } }),
    });
    await s.startTurn();
    expect(s.provider.current('tab-1')?.deny).toEqual(['AskUserQuestion']);
  });

  it.each([
    ['a missing', undefined],
    ['an ending', makeRecord({ ending: true })],
    ['a retired', makeRecord({ retired: true })],
    ['a not started', makeRecord({ query: null })],
    [
      'a missing launch snapshot of a',
      makeRecord({ launchDisallowedTools: undefined }),
    ],
    ['an unreadable level of a', makeRecord({ permissionLevel: 'other' })],
  ])('returns undefined for %s session', async (_name, record) => {
    const s = setup({ record });
    await s.startTurn();
    expect(s.provider.current('tab-1')).toBeUndefined();
  });

  it('returns undefined after the caller session ended', async () => {
    const s = setup({ record: makeRecord() });
    await s.startTurn();
    expect(s.provider.current('tab-1')).toBeDefined();
    s.end();
    expect(s.provider.current('tab-1')).toBeUndefined();
  });
});

describe('BotDelegationCallerAdapter', () => {
  it('returns the cap of a live chat session', async () => {
    const s = setup({ record: makeRecord() });
    await s.startTurn();
    expect(s.port.resolveCaller('tab-1')).toEqual({
      ok: true,
      cap: {
        callerSessionId: 'tab-1',
        level: 'auto-edit',
        deny: [],
        attended: true,
        callerRuntime: 'claude-sdk',
      },
      workspaceRoot: null,
    });
  });

  it('returns the project root of the live session', async () => {
    const s = setup({
      record: makeRecord({ config: { projectPath: '/workspace/project' } }),
    });
    await s.startTurn();
    expect(s.port.resolveCaller('tab-1')).toMatchObject({
      ok: true,
      workspaceRoot: '/workspace/project',
    });
  });

  it('puts the Command Center tool list into the deny list', async () => {
    const s = setup({
      record: makeRecord({ config: { sessionRole: 'command-center' } }),
    });
    await s.startTurn();
    const resolved = s.port.resolveCaller('tab-1');
    expect(resolved).toMatchObject({
      ok: true,
      cap: { deny: [...COMMAND_CENTER_DISALLOWED_TOOLS] },
    });
  });

  it.each([
    ['no renderer is open', makeRecord(), []],
    [
      'a messaging gateway drives the session',
      makeRecord({ tabId: 'gw-1' }),
      ['ptah.main'],
    ],
  ])('is unattended when %s', async (_name, record, webviews) => {
    const s = setup({ record, webviews });
    s.provider.current('sdk-1');
    await flush();
    expect(s.port.resolveCaller('sdk-1')).toMatchObject({
      ok: true,
      cap: { attended: false },
    });
  });

  it.each([
    ['an unknown id', {}, /running Claude chat session/],
    ['a bot session', { record: makeRecord(), bot: true }, /bot session/],
    [
      'a session with a bot link',
      {
        record: makeRecord(),
        owner: { kind: 'refused' as const, reason: 'superseded' },
      },
      /bot session/,
    ],
    [
      'a session with an unattended policy',
      { record: makeRecord(), unattendedId: 'tab-1' },
      /unattended/,
    ],
    [
      'an unavailable bot store',
      {
        record: makeRecord(),
        owner: { kind: 'unavailable' as const, reason: 'closed' },
      },
      /could not be read/,
    ],
  ])('refuses %s', async (_name, input, reason) => {
    const s = setup(input);
    await s.startTurn();
    expect(s.port.resolveCaller('tab-1')).toEqual({
      ok: false,
      code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
      reason: expect.stringMatching(reason),
    });
  });
});
