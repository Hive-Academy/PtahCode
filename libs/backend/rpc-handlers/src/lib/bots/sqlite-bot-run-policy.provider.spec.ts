import 'reflect-metadata';
import { decideBotToolCall } from '@ptah-extension/agent-sdk';
import type {
  BotLivenessReader,
  BotRepository,
  BotRunRepository,
  StoredBot,
  StoredBotRun,
  StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotDefinition,
  BotRunPolicySnapshot,
} from '@ptah-extension/shared';
import { SqliteBotRunPolicyProvider } from './sqlite-bot-run-policy.provider';

const VALID_POLICY: BotRunPolicySnapshot = {
  mode: 'ask',
  initialLevel: 'ask',
  allow: ['Read'],
  deny: ['Bash'],
  hostDeny: ['execute_code'],
};

function makeLink(
  overrides: Partial<StoredBotSessionLink> = {},
): StoredBotSessionLink {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    conversationId: '00000000-0000-4000-8000-000000000001',
    ordinal: 1,
    tabId: 'tab-1',
    sessionId: 'sdk-1',
    state: 'active',
    predecessorId: null,
    successorId: null,
    handoffSummary: null,
    runtimeKey: null,
    runtimeSessionId: null,
    failure: null,
    createdAt: 100,
    endedAt: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<StoredBotRun> = {}): StoredBotRun {
  return {
    id: '00000000-0000-4000-8000-000000000020',
    conversationId: '00000000-0000-4000-8000-000000000001',
    linkId: '00000000-0000-4000-8000-000000000010',
    botId: 'bot-1',
    sequence: 1,
    kind: 'message',
    trigger: 'manual',
    source: 'ui',
    state: 'running',
    prompt: 'hello',
    botName: 'Reviewer',
    clientMessageId: '00000000-0000-4000-8000-000000000030',
    revision: 1,
    config: {
      schemaVersion: 1,
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      skills: [],
      memoryScope: { kind: 'private' },
      policy: VALID_POLICY,
    },
    steersRunId: null,
    sessionId: 'sdk-1',
    hostPid: 123,
    hostStartedAt: 100,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    costSource: null,
    runtimeHandle: null,
    resultText: null,
    transcriptRef: null,
    error: null,
    queuedAt: 100,
    startedAt: 101,
    endedAt: null,
    ...overrides,
  };
}

function makeBot(archivedAt: number | null = null): StoredBot {
  const definition: BotDefinition = {
    schemaVersion: 2,
    id: 'bot-1',
    revision: 1,
    name: 'Reviewer',
    description: 'desc',
    instructions: 'Review carefully.',
    scope: { kind: 'user' },
    runtime: { kind: 'default' },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    memoryScope: { kind: 'private' },
    origin: { kind: 'manual' },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    archivedAt,
  };
  return { raw: definition, definition, diagnostics: [] };
}

function createMocks(
  options: {
    links?: Record<string, StoredBotSessionLink | null>;
    runs?: Record<string, StoredBotRun | null>;
    liveBot?: StoredBot | null;
  } = {},
) {
  const links = options.links ?? {};
  const runs = options.runs ?? {};
  const runRepository = {
    findLinkBySession: jest.fn((id: string) => links[id] ?? null),
    activeOrLatestRun: jest.fn((linkId: string) => runs[linkId] ?? null),
  } as unknown as jest.Mocked<BotRunRepository>;
  const botRepository = {
    findLiveById: jest.fn(() =>
      options.liveBot === undefined ? makeBot() : options.liveBot,
    ),
  } as unknown as jest.Mocked<BotRepository & BotLivenessReader>;
  return { runRepository, botRepository };
}

describe('SqliteBotRunPolicyProvider', () => {
  it('fails closed as unavailable when run repository is missing', () => {
    const provider = new SqliteBotRunPolicyProvider(null, null);
    expect(provider.lookup({ routingId: 'tab-1' })).toEqual({
      kind: 'unavailable',
      reason: 'Bot run repository is unavailable.',
    });
  });

  it('returns none for empty ids or ordinary sessions without a bot link', () => {
    const { runRepository, botRepository } = createMocks();
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );
    expect(provider.lookup({})).toEqual({ kind: 'none' });
    expect(provider.lookup({ sessionId: '  ', routingId: '' })).toEqual({
      kind: 'none',
    });
    expect(
      provider.lookup({ sessionId: 'ordinary-1', routingId: 'ordinary-tab' }),
    ).toEqual({ kind: 'none' });
  });

  it('returns active policy when looked up by tabId or sdk sessionId', () => {
    const link = makeLink();
    const run = makeRun();
    const { runRepository, botRepository } = createMocks({
      links: { 'tab-1': link, 'sdk-1': link },
      runs: { [link.id]: run },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ routingId: 'tab-1' })).toEqual({
      kind: 'active',
      botId: 'bot-1',
      runId: run.id,
      policy: VALID_POLICY,
    });
    expect(provider.lookup({ sessionId: 'sdk-1' })).toEqual({
      kind: 'active',
      botId: 'bot-1',
      runId: run.id,
      policy: VALID_POLICY,
    });
  });

  it('resolves candidate and promoted link policies from their own direct active rollover run without falling back to predecessor', () => {
    const activeLink = makeLink({ id: '00000000-0000-4000-8000-000000000010' });
    const candidateLink = makeLink({
      id: '00000000-0000-4000-8000-000000000011',
      tabId: 'tab-2',
      sessionId: null,
      state: 'candidate',
      predecessorId: activeLink.id,
    });
    const predecessorRun = makeRun({
      state: 'completed',
      linkId: activeLink.id,
    });
    const candidateKickoffRun = makeRun({
      id: '00000000-0000-4000-8000-000000000021',
      kind: 'rollover',
      state: 'starting',
      linkId: candidateLink.id,
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: { ...VALID_POLICY, deny: ['Bash', 'Edit'] },
      },
    });
    const { runRepository, botRepository } = createMocks({
      links: { 'tab-2': candidateLink },
      runs: {
        [activeLink.id]: predecessorRun,
        [candidateLink.id]: candidateKickoffRun,
      },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ routingId: 'tab-2' })).toEqual({
      kind: 'active',
      botId: 'bot-1',
      runId: candidateKickoffRun.id,
      policy: { ...VALID_POLICY, deny: ['Bash', 'Edit'] },
    });

    // Candidate link with no direct run must refuse rather than falling back to predecessor.
    runRepository.activeOrLatestRun.mockReturnValueOnce(null);
    expect(provider.lookup({ routingId: 'tab-2' })).toEqual({
      kind: 'refused',
      reason: 'Bot session link has no recorded run.',
    });

    // Promoted active link (with predecessorId) also resolves from its own direct active run.
    const promotedLink = makeLink({
      id: candidateLink.id,
      tabId: 'tab-2',
      sessionId: 'sdk-2',
      state: 'active',
      predecessorId: activeLink.id,
    });
    const promotedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000022',
      state: 'running',
      linkId: promotedLink.id,
    });
    runRepository.findLinkBySession.mockReturnValueOnce(promotedLink);
    runRepository.activeOrLatestRun.mockReturnValueOnce(promotedRun);
    expect(provider.lookup({ sessionId: 'sdk-2' })).toEqual({
      kind: 'active',
      botId: 'bot-1',
      runId: promotedRun.id,
      policy: VALID_POLICY,
    });
  });

  it('refuses superseded, failed, dead-bot, and stopped runs', () => {
    const superseded = makeLink({ state: 'superseded' });
    const failed = makeLink({ state: 'failed', failure: 'Kickoff failed' });
    const active = makeLink();
    const stoppedRun = makeRun({ state: 'stopped' });
    const { runRepository, botRepository } = createMocks({
      links: {
        sup: superseded,
        fail: failed,
        act: active,
      },
      runs: { [active.id]: stoppedRun },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ sessionId: 'sup' })).toEqual({
      kind: 'refused',
      reason: 'Bot session link has been superseded.',
    });
    expect(provider.lookup({ sessionId: 'fail' })).toEqual({
      kind: 'refused',
      reason: 'Kickoff failed',
    });
    expect(provider.lookup({ sessionId: 'act' })).toEqual({
      kind: 'refused',
      reason: 'Bot run is stopped.',
    });

    const runningRun = makeRun({ state: 'running' });
    runRepository.activeOrLatestRun.mockReturnValueOnce(runningRun);
    botRepository.findLiveById.mockReturnValueOnce(null);
    expect(provider.lookup({ sessionId: 'act' })).toEqual({
      kind: 'refused',
      reason: 'Bot no longer exists.',
    });

    runRepository.activeOrLatestRun.mockReturnValueOnce(runningRun);
    botRepository.findLiveById.mockReturnValueOnce(makeBot(12345));
    expect(provider.lookup({ sessionId: 'act' })).toEqual({
      kind: 'refused',
      reason: 'Bot is archived.',
    });
  });

  it('completed run is not authority for new tool calls', () => {
    const active = makeLink();
    const completedRun = makeRun({ state: 'completed' });
    const { runRepository, botRepository } = createMocks({
      links: { 'sdk-1': active },
      runs: { [active.id]: completedRun },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ sessionId: 'sdk-1' })).toEqual({
      kind: 'refused',
      reason: 'Bot run is completed.',
    });
    const gateDecision = decideBotToolCall({
      provider,
      ids: { sessionId: 'sdk-1' },
      toolName: 'Read',
      seam: 'pre-tool-use',
      isBotSession: true,
    });
    expect(gateDecision.outcome).toBe('deny');
  });

  it('denies Edit after revision change between runs', () => {
    const active = makeLink();
    const rev1Run = makeRun({
      id: '00000000-0000-4000-8000-000000000020',
      revision: 1,
      state: 'completed',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'auto',
          initialLevel: 'yolo',
          allow: ['Edit'],
          deny: [],
          hostDeny: [],
        },
      },
    });
    const rev2Run = makeRun({
      id: '00000000-0000-4000-8000-000000000025',
      sequence: 2,
      revision: 2,
      state: 'running',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'auto',
          initialLevel: 'yolo',
          allow: [],
          deny: ['Edit'],
          hostDeny: [],
        },
      },
    });
    const { runRepository, botRepository } = createMocks({
      links: { 'sdk-1': active },
      runs: { [active.id]: rev1Run },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    // Completed rev 1 run cannot authorize tools; rev 2 running run enforces deny: ['Edit'].
    expect(provider.lookup({ sessionId: 'sdk-1' }).kind).toBe('refused');
    runRepository.activeOrLatestRun.mockReturnValue(rev2Run);
    const rev2Lookup = provider.lookup({ sessionId: 'sdk-1' });
    expect(rev2Lookup).toEqual({
      kind: 'active',
      botId: 'bot-1',
      runId: rev2Run.id,
      policy: {
        mode: 'auto',
        initialLevel: 'yolo',
        allow: [],
        deny: ['Edit'],
        hostDeny: [],
      },
    });
    const editDecision = decideBotToolCall({
      provider,
      ids: { sessionId: 'sdk-1' },
      toolName: 'Edit',
      seam: 'pre-tool-use',
      isBotSession: true,
    });
    expect(editDecision.outcome).toBe('deny');
  });

  it("summary run snapshot mode 'deny' blocks all non-safe/non-allowed tools", () => {
    const active = makeLink();
    const summaryRun = makeRun({
      id: '00000000-0000-4000-8000-000000000029',
      kind: 'rollover',
      state: 'running',
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: {
          mode: 'deny',
          initialLevel: 'ask',
          allow: [],
          deny: [],
          hostDeny: ['execute_code'],
        },
      },
    });
    const { runRepository, botRepository } = createMocks({
      links: { 'sdk-1': active },
      runs: { [active.id]: summaryRun },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    for (const toolName of ['Bash', 'Edit', 'Write', 'execute_code']) {
      const decision = decideBotToolCall({
        provider,
        ids: { sessionId: 'sdk-1' },
        toolName,
        seam: 'can-use-tool',
        isBotSession: true,
      });
      expect(decision.outcome).toBe('deny');
    }
  });

  it('refuses when sessionId and routingId point to different links or snapshot is malformed', () => {
    const link1 = makeLink({ id: '00000000-0000-4000-8000-000000000010' });
    const link2 = makeLink({ id: '00000000-0000-4000-8000-000000000012' });
    const badRun = makeRun({
      config: {
        schemaVersion: 1,
        runtime: 'claude-sdk',
        providerId: 'anthropic',
        model: 'claude-sonnet-4-5',
        skills: [],
        memoryScope: { kind: 'private' },
        policy: { mode: 'invalid' } as unknown as BotRunPolicySnapshot,
      },
    });
    const { runRepository, botRepository } = createMocks({
      links: { s1: link1, t2: link2 },
      runs: { [link1.id]: badRun },
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ sessionId: 's1', routingId: 't2' })).toEqual({
      kind: 'refused',
      reason: 'Session identity conflicts with routing identity.',
    });
    expect(provider.lookup({ sessionId: 's1' })).toEqual({
      kind: 'refused',
      reason: 'Bot run policy snapshot is invalid.',
    });
  });

  it('fails closed as unavailable when repository throws', () => {
    const { runRepository, botRepository } = createMocks();
    runRepository.findLinkBySession.mockImplementation(() => {
      throw new Error('SQLITE_BUSY');
    });
    const provider = new SqliteBotRunPolicyProvider(
      runRepository,
      botRepository,
    );

    expect(provider.lookup({ sessionId: 's1' })).toEqual({
      kind: 'unavailable',
      reason: 'SQLITE_BUSY',
    });
  });

  describe('disabled bot', () => {
    function disabledBot(archivedAt: number | null = null): StoredBot {
      const bot = makeBot(archivedAt);
      return {
        ...bot,
        definition: bot.definition && { ...bot.definition, enabled: false },
      };
    }

    function lookup(state: StoredBotRun['state'], liveBot: StoredBot | null) {
      const link = makeLink();
      const { runRepository, botRepository } = createMocks({
        links: { 'sdk-1': link },
        runs: { [link.id]: makeRun({ state }) },
        liveBot,
      });
      return new SqliteBotRunPolicyProvider(
        runRepository,
        botRepository,
      ).lookup({ sessionId: 'sdk-1' });
    }

    it.each(['starting', 'running'] as const)(
      'keeps the policy of a %s run',
      (state) => {
        expect(lookup(state, disabledBot())).toMatchObject({
          kind: 'active',
          policy: VALID_POLICY,
        });
      },
    );

    it('refuses a queued run, which has not been claimed', () => {
      expect(lookup('queued', disabledBot()).kind).toBe('refused');
    });

    it('refuses the running run of an archived or a deleted bot', () => {
      expect(lookup('running', disabledBot(500)).kind).toBe('refused');
      expect(lookup('running', null).kind).toBe('refused');
    });
  });
});
