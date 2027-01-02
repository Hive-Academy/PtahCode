import { randomUUID } from 'node:crypto';
import type {
  BotRepository,
  StoredBot,
} from '@ptah-extension/persistence-sqlite';
import type { BotDefinitionV2, BotScope } from '@ptah-extension/shared';
import type {
  BotSessionHostPort,
  BotWorkspaceAuthorizationPort,
} from './bot-ports';
import {
  BotRunConfigResolver,
  buildBotSystemPrompt,
  callerCapOf,
  toBotRun,
  toToolFreeConfig,
} from './bot-run-config';

const ROOT = '/workspace/project';
const BOT_ID = randomUUID();
const scope: BotScope = { kind: 'workspace', workspaceRoot: ROOT };

function makeBot(overrides: Partial<BotDefinitionV2> = {}): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: BOT_ID,
    revision: 3,
    name: 'Reviewer',
    description: 'Reviews diffs',
    instructions: 'Check carefully.',
    scope,
    runtime: { kind: 'default' },
    memoryScope: { kind: 'private' },
    skills: [{ id: 'code-review' }],
    toolRequirements: { allow: ['Read'], deny: ['Bash'] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: true,
    createdAt: 1000,
    updatedAt: 2000,
    archivedAt: null,
    origin: { kind: 'manual' },
    ...overrides,
  };
}

function makeDeps(
  bot: BotDefinitionV2 | null,
  resolveImpl?: BotSessionHostPort['resolve'],
) {
  const botRepository: Pick<BotRepository, 'get'> = {
    get: (_id, requestedScope) => {
      if (!bot) return null;
      if (JSON.stringify(bot.scope) !== JSON.stringify(requestedScope)) {
        return null;
      }
      const row: StoredBot = { raw: bot, definition: bot, diagnostics: [] };
      return row;
    },
  };
  const workspaceAuthorization: BotWorkspaceAuthorizationPort = {
    authorize: async (root) => {
      if (root !== ROOT) throw new Error('Unauthorized');
      return ROOT;
    },
  };
  const sessionHost: Pick<BotSessionHostPort, 'resolve'> = {
    resolve:
      resolveImpl ??
      (async () => ({
        ok: true,
        runtime: 'claude-sdk',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
        effort: 'high',
        accountLabel: 'dev@example.com',
        hostDeny: ['execute_code', 'ptah_memory_search'],
      })),
  };
  return {
    resolver: new BotRunConfigResolver(
      botRepository,
      workspaceAuthorization,
      sessionHost,
    ),
  };
}

describe('BotRunConfigResolver', () => {
  it('resolves and deep-freezes BotResolvedConfig with policy snapshot for default runtime', async () => {
    const bot = makeBot({ approvalRules: { mode: 'auto' } });
    const { resolver } = makeDeps(bot);

    const resolved = await resolver.resolveForClaim(bot.id, ROOT);

    expect(resolved.workspaceRoot).toBe(ROOT);
    expect(resolved.bot.revision).toBe(3);
    expect(resolved.config).toEqual({
      schemaVersion: 1,
      runtime: 'claude-sdk',
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      accountLabel: 'dev@example.com',
      skills: [{ id: 'code-review' }],
      memoryScope: { kind: 'private' },
      policy: {
        mode: 'auto',
        initialLevel: 'yolo',
        allow: ['Read'],
        deny: ['Bash'],
        hostDeny: ['execute_code', 'ptah_memory_search'],
      },
    });
    expect(Object.isFrozen(resolved.config)).toBe(true);
    expect(Object.isFrozen(resolved.config.policy)).toBe(true);
    expect(Object.isFrozen(resolved.config.policy.deny)).toBe(true);
  });

  it.each(['plan', 'ask', 'auto-edit'] as const)(
    'carries the caller cap and never starts in bypass under a caller at %s',
    async (level) => {
      const bot = makeBot({ approvalRules: { mode: 'auto' } });
      const { resolver } = makeDeps(bot);
      const cap = {
        callerSessionId: 'caller-1',
        level,
        deny: ['Write'],
        attended: true,
      };

      const { config } = await resolver.resolveForClaim(bot.id, ROOT, cap);

      expect(config.policy).toMatchObject({
        mode: 'auto',
        initialLevel: 'ask',
        delegated: true,
        callerCap: cap,
      });
      expect(toToolFreeConfig(config).policy).toMatchObject({
        delegated: true,
        callerCap: cap,
      });
    },
  );

  it('starts a delegated run in bypass when the bot and its caller both do', async () => {
    const cap = {
      callerSessionId: 'caller-1',
      level: 'yolo' as const,
      deny: [],
      attended: true,
    };
    for (const [mode, initialLevel] of [
      ['auto', 'yolo'],
      ['ask', 'ask'],
      ['deny', 'ask'],
    ] as const) {
      const bot = makeBot({ approvalRules: { mode } });
      const { resolver } = makeDeps(bot);
      const { config } = await resolver.resolveForClaim(bot.id, ROOT, cap);
      expect(config.policy.initialLevel).toBe(initialLevel);
    }
  });

  it('refuses a delegation that has no stored caller cap', () => {
    expect(callerCapOf({ kind: 'direct', callerCap: null })).toBeNull();
    expect(() => callerCapOf({ kind: 'delegation', callerCap: null })).toThrow(
      expect.objectContaining({ code: 'BOT_POLICY_UNAVAILABLE' }),
    );
  });

  it('sets initialLevel to ask for ask and deny approval modes', async () => {
    for (const mode of ['ask', 'deny'] as const) {
      const bot = makeBot({ approvalRules: { mode } });
      const { resolver } = makeDeps(bot);
      const resolved = await resolver.resolveForClaim(bot.id, ROOT);
      expect(resolved.config.policy.mode).toBe(mode);
      expect(resolved.config.policy.initialLevel).toBe('ask');
    }
  });

  it('allows main runtime when provider matches workspace active claude-sdk provider', async () => {
    const bot = makeBot({
      runtime: {
        kind: 'main',
        providerId: 'claude-cli',
        model: 'claude-opus-4-6',
        effort: 'max',
      },
    });
    const { resolver } = makeDeps(bot);
    const resolved = await resolver.resolveForClaim(bot.id, ROOT);
    expect(resolved.config.providerId).toBe('claude-cli');
    expect(resolved.config.model).toBe('claude-opus-4-6');
    expect(resolved.config.effort).toBe('max');
  });

  // TASK_2027_049_93ca: Unsloth Studio resolves like the other local servers.
  it.each(['ollama', 'lm-studio', 'unsloth-studio'])(
    'resolves a main runtime bot on the local provider %s',
    async (providerId) => {
      const bot = makeBot({
        runtime: { kind: 'main', providerId, model: 'qwen3-8b' },
      });
      const { resolver } = makeDeps(bot, async () => ({
        ok: true,
        runtime: 'claude-sdk',
        providerId,
        model: 'other-model',
        hostDeny: [],
      }));
      const resolved = await resolver.resolveForClaim(bot.id, ROOT);
      expect(resolved.config).toMatchObject({
        runtime: 'claude-sdk',
        providerId,
        model: 'qwen3-8b',
      });
    },
  );

  it('refuses lane runtime bots with BOT_RUNTIME_UNSUPPORTED without calling host', async () => {
    const resolveSpy = jest.fn();
    const bot = makeBot({
      runtime: {
        kind: 'lane',
        target: { kind: 'ptah-cli', ptahCliId: 'codex-lane' },
      },
    });
    const { resolver } = makeDeps(bot, resolveSpy);

    await expect(resolver.resolveForClaim(bot.id, ROOT)).rejects.toMatchObject({
      code: 'BOT_RUNTIME_UNSUPPORTED',
      message: expect.stringContaining('Lane'),
    });
    expect(resolveSpy).not.toHaveBeenCalled();
  });

  it('refuses second-provider main runtime bots with BOT_RUNTIME_UNSUPPORTED and no silent substitution', async () => {
    const bot = makeBot({
      runtime: {
        kind: 'main',
        providerId: 'openrouter',
        model: 'anthropic/claude-sonnet-4',
      },
    });
    const { resolver } = makeDeps(bot, async () => ({
      ok: true,
      runtime: 'claude-sdk',
      providerId: 'claude-cli',
      model: 'claude-sonnet-4-6',
      hostDeny: [],
    }));

    await expect(resolver.resolveForClaim(bot.id, ROOT)).rejects.toMatchObject({
      code: 'BOT_RUNTIME_UNSUPPORTED',
      message: expect.stringContaining('openrouter'),
    });
  });

  it('refuses disabled, archived, missing-resource, and unauthorized-workspace calls', async () => {
    await expect(
      makeDeps(makeBot({ enabled: false })).resolver.resolveForClaim(
        BOT_ID,
        ROOT,
      ),
    ).rejects.toMatchObject({ code: 'BOT_DISABLED' });

    await expect(
      makeDeps(makeBot({ archivedAt: 1500 })).resolver.resolveForClaim(
        BOT_ID,
        ROOT,
      ),
    ).rejects.toMatchObject({ code: 'BOT_ARCHIVED' });

    await expect(
      makeDeps(makeBot(), async () => ({
        ok: false,
        code: 'BOT_RESOURCE_MISSING',
        reason: 'Skill code-review is missing.',
      })).resolver.resolveForClaim(BOT_ID, ROOT),
    ).rejects.toMatchObject({
      code: 'BOT_RESOURCE_MISSING',
      message: 'Skill code-review is missing.',
    });

    await expect(
      makeDeps(makeBot()).resolver.resolveForClaim(BOT_ID, '/other/root'),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED_WORKSPACE' });
  });

  it('builds systemPrompt with instructions, skills, and handoff summary marked as bot configuration', () => {
    const prompt = buildBotSystemPrompt({
      botName: 'Reviewer',
      instructions: 'Inspect every diff.',
      skills: [{ id: 'code-review' }, { id: 'security-audit' }],
      handoffSummary: 'Already checked auth module.',
    });
    expect(prompt).toContain('[Bot Configuration]');
    expect(prompt).toContain('Bot: Reviewer');
    expect(prompt).toContain('[Bot Instructions]\nInspect every diff.');
    expect(prompt).toContain('[Bot Skills]\n- code-review\n- security-audit');
    expect(prompt).toContain(
      '[Rollover Handoff Summary]\nAlready checked auth module.',
    );
  });

  it('derives a frozen tool-free policy snapshot and projects historical botName in toBotRun', async () => {
    const bot = makeBot({
      name: 'HistoricalName',
      approvalRules: { mode: 'auto' },
    });
    const { resolver } = makeDeps(bot);
    const resolved = await resolver.resolveForClaim(bot.id, ROOT);
    const toolFree = toToolFreeConfig(resolved.config);

    expect(toolFree.policy).toEqual({
      mode: 'deny',
      initialLevel: 'ask',
      allow: [],
      deny: ['Bash'],
      hostDeny: ['execute_code', 'ptah_memory_search'],
      noTools: true,
    });
    expect(Object.isFrozen(toolFree)).toBe(true);
    expect(Object.isFrozen(toolFree.policy)).toBe(true);

    const dto = toBotRun({
      id: randomUUID(),
      conversationId: randomUUID(),
      linkId: null,
      botId: bot.id,
      botName: 'HistoricalName',
      sequence: 1,
      kind: 'message',
      source: 'ui',
      state: 'completed',
      prompt: 'hi',
      revision: 3,
      config: resolved.config,
      steersRunId: null,
      sessionId: null,
      error: null,
      queuedAt: 100,
      startedAt: 110,
      endedAt: 120,
      clientMessageId: randomUUID(),
      trigger: 'manual',
      hostPid: 1,
      hostStartedAt: 1,
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      costSource: null,
      runtimeHandle: null,
      resultText: null,
      transcriptRef: null,
    });
    expect(dto.botName).toBe('HistoricalName');
    expect(dto.usage).toBeNull();
  });

  it('assertSupportedSubmission rejects lane and mismatched main provider bots', async () => {
    const laneBot = makeBot({
      runtime: {
        kind: 'lane',
        target: { kind: 'system', cli: 'codex' },
      },
    });
    await expect(
      makeDeps(laneBot).resolver.assertSupportedSubmission(laneBot, ROOT),
    ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });

    const secondProviderBot = makeBot({
      runtime: {
        kind: 'main',
        providerId: 'openrouter',
        model: 'anthropic/claude-sonnet-4',
      },
    });
    await expect(
      makeDeps(secondProviderBot).resolver.assertSupportedSubmission(
        secondProviderBot,
        ROOT,
      ),
    ).rejects.toMatchObject({ code: 'BOT_RUNTIME_UNSUPPORTED' });

    const matchingMainBot = makeBot({
      runtime: {
        kind: 'main',
        providerId: 'claude-cli',
        model: 'claude-sonnet-4-6',
      },
    });
    await expect(
      makeDeps(matchingMainBot).resolver.assertSupportedSubmission(
        matchingMainBot,
        ROOT,
      ),
    ).resolves.toBeUndefined();
  });
});
