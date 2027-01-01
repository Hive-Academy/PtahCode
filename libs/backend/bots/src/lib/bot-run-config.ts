import {
  BotRepositoryError,
  BotRunRepositoryError,
  type BotConversationSnapshot,
  type BotRepository,
  type StoredBotConversation,
  type StoredBotRun,
  type StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import {
  BotResolvedConfigSchema,
  type BotCallerCap,
  type BotConversation,
  type BotConversationPhase,
  type BotRecord,
  type BotRecordState,
  type BotResolvedConfig,
  type BotRolloverPrompt,
  type BotRun,
  type BotRunPolicySnapshot,
  type BotRunUsage,
  type BotScope,
  type BotSessionLink,
  type BotSkillRef,
} from '@ptah-extension/shared';
import type {
  BotHostResolution,
  BotSessionHostPort,
  BotWorkspaceAuthorizationPort,
} from './bot-ports';
import {
  logInternalBotFailure,
  sanitizePublicFailureReason,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import { BotDomainError, readStoredBot } from './bot-schema-upgrades';

export interface ResolvedBotExecution {
  readonly bot: BotRecord;
  readonly workspaceRoot: string;
  readonly config: BotResolvedConfig;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const prop of Object.values(value as Record<string, unknown>)) {
    deepFreeze(prop);
  }
  return value;
}

/**
 * Resolves and validates a bot's workspace root, current record, runtime
 * eligibility, and frozen {@link BotResolvedConfig} + policy snapshot.
 *
 * Refuses disabled, archived, lane-runtime, and non-active-provider bots with
 * explicit domain error codes and visible reasons.
 */
export class BotRunConfigResolver {
  constructor(
    private readonly botRepository: Pick<BotRepository, 'get'>,
    private readonly workspaceAuthorization: BotWorkspaceAuthorizationPort,
    private readonly sessionHost: Pick<BotSessionHostPort, 'resolve'>,
    private readonly logger?: BotDiagnosticLogger,
  ) {}

  async authorizeWorkspace(workspaceRoot: string): Promise<string> {
    try {
      return await this.workspaceAuthorization.authorize(workspaceRoot);
    } catch (error: unknown) {
      if (error instanceof BotDomainError) throw error;
      throw new BotDomainError(
        'UNAUTHORIZED_WORKSPACE',
        'Workspace is not authorized.',
      );
    }
  }

  loadBot(botId: string, authorizedRoot: string): BotRecord {
    const scopes: BotScope[] = [
      { kind: 'user' },
      { kind: 'workspace', workspaceRoot: authorizedRoot },
    ];
    let match: BotRecord | undefined;
    for (const scope of scopes) {
      let row;
      try {
        row = this.botRepository.get(botId, scope);
      } catch (error: unknown) {
        if (error instanceof BotDomainError) throw error;
        if (error instanceof BotRepositoryError) {
          const codes = {
            conflict: 'BOT_REVISION_CONFLICT',
            'not-found': 'BOT_NOT_FOUND',
            invalid: 'INVALID_PARAMS',
            'scope-denied': 'UNAUTHORIZED_WORKSPACE',
            quota: 'INVALID_PARAMS',
          } as const;
          throw new BotDomainError(
            codes[error.code],
            'Bot storage refused the operation.',
          );
        }
        throw new BotDomainError(
          'PERSISTENCE_UNAVAILABLE',
          'Bot storage is unavailable.',
        );
      }
      if (!row) continue;
      if (match) {
        throw new BotDomainError(
          'BOT_REVISION_CONFLICT',
          'Bot identity is ambiguous across open scopes.',
        );
      }
      match = readStoredBot(row, scope, botId);
    }
    if (!match) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot not found.');
    }
    return match;
  }

  /**
   * `callerCap` is the stored cap of a delegation conversation (see
   * {@link callerCapOf}) and null for a direct one. A delegated run starts in
   * bypass only when both the bot and its caller do.
   */
  async resolveForClaim(
    botId: string,
    workspaceRoot: string,
    callerCap: BotCallerCap | null = null,
  ): Promise<ResolvedBotExecution> {
    const authorizedRoot = await this.authorizeWorkspace(workspaceRoot);
    const bot = this.loadBot(botId, authorizedRoot);
    assertBotCanRun(bot);
    this.assertSupportedRuntimeShape(bot);

    let resolution: BotHostResolution;
    try {
      resolution = await this.sessionHost.resolve({
        botId: bot.id,
        workspaceRoot: authorizedRoot,
        runtime: bot.runtime,
        skills: bot.skills,
      });
    } catch (error: unknown) {
      if (error instanceof BotDomainError) throw error;
      throw new BotDomainError(
        'BOT_POLICY_UNAVAILABLE',
        'Bot runtime configuration could not be resolved.',
      );
    }

    if (!resolution.ok) {
      logInternalBotFailure(
        this.logger,
        `Bot host resolution refused (${resolution.code})`,
        resolution.reason,
      );
      const safeMessage = hasPathLikeSegment(resolution.reason)
        ? sanitizePublicFailureReason({
            code: resolution.code,
            fallbackCode: resolution.code,
          })
        : resolution.reason;
      throw new BotDomainError(resolution.code, safeMessage);
    }
    if (resolution.runtime !== 'claude-sdk') {
      throw new BotDomainError(
        'BOT_RUNTIME_UNSUPPORTED',
        'Only claude-sdk runtimes are supported for bot conversations.',
      );
    }
    if (
      bot.runtime.kind === 'main' &&
      resolution.providerId !== bot.runtime.providerId
    ) {
      throw new BotDomainError(
        'BOT_RUNTIME_UNSUPPORTED',
        `Bot main provider "${bot.runtime.providerId}" does not match the workspace active provider "${resolution.providerId}".`,
      );
    }

    const policy: BotRunPolicySnapshot = {
      mode: bot.approvalRules.mode,
      initialLevel:
        bot.approvalRules.mode === 'auto' &&
        (callerCap === null || callerCap.level === 'yolo')
          ? 'yolo'
          : 'ask',
      allow: [...bot.toolRequirements.allow],
      deny: [...bot.toolRequirements.deny],
      hostDeny: [...resolution.hostDeny],
      ...(callerCap === null ? {} : { delegated: true, callerCap }),
    };

    const effort =
      bot.runtime.kind === 'main' && bot.runtime.effort !== undefined
        ? bot.runtime.effort
        : resolution.effort;

    const rawConfig: BotResolvedConfig = {
      schemaVersion: 1,
      runtime: 'claude-sdk',
      providerId: resolution.providerId,
      model: bot.runtime.kind === 'main' ? bot.runtime.model : resolution.model,
      ...(effort === undefined ? {} : { effort }),
      ...(resolution.accountLabel === undefined
        ? {}
        : { accountLabel: resolution.accountLabel }),
      skills: bot.skills.map((skill) => ({ id: skill.id })),
      memoryScope: bot.memoryScope,
      policy,
    };

    const parsed = BotResolvedConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw new BotDomainError(
        'BOT_POLICY_UNAVAILABLE',
        'Resolved bot configuration is invalid.',
      );
    }

    return {
      bot,
      workspaceRoot: authorizedRoot,
      config: deepFreeze(parsed.data),
    };
  }

  /**
   * Validates that a bot queued while the conversation is busy still uses a
   * supported runtime and matching active main provider.
   */
  async assertSupportedSubmission(
    bot: BotRecord,
    authorizedRoot: string,
  ): Promise<void> {
    this.assertSupportedRuntimeShape(bot);
    if (bot.runtime.kind !== 'main') return;

    let resolution: BotHostResolution;
    try {
      resolution = await this.sessionHost.resolve({
        botId: bot.id,
        workspaceRoot: authorizedRoot,
        runtime: bot.runtime,
        skills: [],
      });
    } catch (error: unknown) {
      if (error instanceof BotDomainError) throw error;
      logInternalBotFailure(
        this.logger,
        'Bot submission runtime check failed',
        error,
      );
      throw new BotDomainError(
        'BOT_POLICY_UNAVAILABLE',
        'Bot runtime configuration could not be resolved.',
      );
    }
    if (!resolution.ok) {
      logInternalBotFailure(
        this.logger,
        `Bot submission runtime check refused (${resolution.code})`,
        resolution.reason,
      );
      throw new BotDomainError(
        resolution.code,
        sanitizePublicFailureReason({
          code: resolution.code,
          fallbackCode: resolution.code,
        }),
      );
    }
    if (
      resolution.runtime !== 'claude-sdk' ||
      resolution.providerId !== bot.runtime.providerId
    ) {
      throw new BotDomainError(
        'BOT_RUNTIME_UNSUPPORTED',
        `Bot main provider "${bot.runtime.providerId}" does not match the workspace active provider "${resolution.providerId}".`,
      );
    }
  }

  private assertSupportedRuntimeShape(bot: BotRecord): void {
    if (bot.runtime.kind === 'lane') {
      throw new BotDomainError(
        'BOT_RUNTIME_UNSUPPORTED',
        'Lane runtimes are not supported for bot conversations yet.',
      );
    }
    if (bot.runtime.kind !== 'default' && bot.runtime.kind !== 'main') {
      throw new BotDomainError(
        'BOT_RUNTIME_UNSUPPORTED',
        'Unsupported bot runtime.',
      );
    }
  }
}

/** Refuses an archived or disabled bot. */
export function assertBotCanRun(
  bot: Pick<BotRecord, 'enabled' | 'archivedAt'>,
): void {
  if (bot.archivedAt !== null) {
    throw new BotDomainError('BOT_ARCHIVED', 'Archived bots cannot run.');
  }
  if (!bot.enabled) {
    throw new BotDomainError('BOT_DISABLED', 'Bot is disabled.');
  }
}

/**
 * The stored caller cap that every run of the conversation carries: null for a
 * direct conversation. A delegation without a cap is refused, never run.
 */
export function callerCapOf(
  conversation: Pick<StoredBotConversation, 'kind' | 'callerCap'>,
): BotCallerCap | null {
  if (conversation.kind !== 'delegation') return null;
  if (conversation.callerCap === null) {
    throw new BotDomainError(
      'BOT_POLICY_UNAVAILABLE',
      'The delegated bot conversation has no caller limits.',
    );
  }
  return conversation.callerCap;
}

/**
 * Builds the bot configuration system prompt injected at session start and
 * rebuilt on every resume or rollover candidate launch.
 */
export function buildBotSystemPrompt(input: {
  readonly botName: string;
  readonly instructions: string;
  readonly skills: readonly BotSkillRef[];
  readonly handoffSummary: string | null;
}): string {
  const sections: string[] = [
    `[Bot Configuration]\nBot: ${input.botName}`,
    `[Bot Instructions]\n${input.instructions}`,
  ];
  if (input.skills.length > 0) {
    sections.push(
      `[Bot Skills]\n${input.skills.map((skill) => `- ${skill.id}`).join('\n')}`,
    );
  }
  if (input.handoffSummary !== null && input.handoffSummary.trim().length > 0) {
    sections.push(`[Rollover Handoff Summary]\n${input.handoffSummary}`);
  }
  return sections.join('\n\n');
}

/**
 * Derives a tool-free (`mode: 'deny'`, `noTools: true`) deep-frozen policy
 * snapshot for rollover summary turns while preserving explicit and host tool
 * denials.
 */
export function toToolFreeConfig(config: BotResolvedConfig): BotResolvedConfig {
  return deepFreeze({
    ...config,
    skills: config.skills.map((skill) => ({ id: skill.id })),
    policy: {
      mode: 'deny',
      initialLevel: 'ask',
      allow: [],
      deny: [...config.policy.deny],
      hostDeny: [...config.policy.hostDeny],
      ...(config.policy.delegated === undefined
        ? {}
        : { delegated: config.policy.delegated }),
      ...(config.policy.callerCap === undefined
        ? {}
        : { callerCap: config.policy.callerCap }),
      noTools: true,
    },
  });
}

function hasPathLikeSegment(text: string): boolean {
  return /[/\\]/.test(text);
}

/** Projects a stored run row onto the strict shared {@link BotRun} DTO. */
export function toBotRun(run: StoredBotRun): BotRun {
  return {
    id: run.id,
    sequence: run.sequence,
    kind: run.kind,
    source: run.source,
    channel: run.channel ?? null,
    state: run.state,
    prompt: run.prompt,
    clientMessageId: run.clientMessageId,
    botName: run.botName,
    revision: run.revision,
    config: run.config,
    steersRunId: run.steersRunId,
    sessionId: run.sessionId,
    error: run.error,
    queuedAt: run.queuedAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    usage: toBotRunUsage(run),
  };
}

/** Null when the runtime reported neither tokens nor cost for the run. */
function toBotRunUsage(run: StoredBotRun): BotRunUsage | null {
  const inputTokens = run.inputTokens ?? null;
  const outputTokens = run.outputTokens ?? null;
  const costUsd = run.costUsd ?? null;
  if (inputTokens === null && outputTokens === null && costUsd === null) {
    return null;
  }
  return {
    inputTokens,
    outputTokens,
    costUsd,
    costSource: run.costSource ?? null,
  };
}

/** Projects a stored session link onto the strict shared {@link BotSessionLink} DTO. */
export function toBotSessionLink(link: StoredBotSessionLink): BotSessionLink {
  return {
    id: link.id,
    ordinal: link.ordinal,
    tabId: link.tabId,
    sessionId: link.sessionId,
    state: link.state,
    predecessorId: link.predecessorId,
    successorId: link.successorId,
    failure: link.failure,
    createdAt: link.createdAt,
    endedAt: link.endedAt,
  };
}

/** Bot fields that a {@link BotConversation} snapshot shows. */
export type BotConversationSubject = Pick<
  BotRecord,
  'id' | 'name' | 'revision' | 'enabled' | 'archivedAt'
>;

/** The one state that decides whether a bot can take messages. */
export function botRecordState(
  bot: Pick<BotRecord, 'enabled' | 'archivedAt'>,
): BotRecordState {
  if (bot.archivedAt !== null) return 'archived';
  return bot.enabled ? 'enabled' : 'disabled';
}

/** Projects a repository snapshot onto the strict shared {@link BotConversation} DTO. */
export function toBotConversation(
  snapshot: BotConversationSnapshot,
  bot: BotConversationSubject,
  rolloverPrompt: BotRolloverPrompt | null,
): BotConversation {
  let phase: BotConversationPhase = 'idle';
  if (snapshot.conversation.rolloverToken !== null) {
    phase = 'rolling-over';
  } else if (snapshot.activeRun !== null) {
    phase = 'working';
  }
  return {
    id: snapshot.conversation.id,
    botId: bot.id,
    botName: bot.name,
    workspaceRoot: snapshot.conversation.workspaceRoot,
    phase,
    currentRevision: bot.revision,
    activeRun: snapshot.activeRun ? toBotRun(snapshot.activeRun) : null,
    queued: snapshot.queued.map(toBotRun),
    activeLink: snapshot.activeLink
      ? toBotSessionLink(snapshot.activeLink)
      : null,
    rolloverPrompt,
    lastRolloverFailure: snapshot.conversation.lastRolloverFailure,
    botState: botRecordState(bot),
  };
}

/** Maps persistence errors from {@link BotRunRepository} to domain errors. */
export function mapRunRepoError(error: unknown): never {
  if (error instanceof BotDomainError) throw error;
  if (error instanceof BotRunRepositoryError) {
    const codes = {
      conflict: 'BOT_REVISION_CONFLICT',
      'not-found': 'BOT_NOT_FOUND',
      invalid: 'INVALID_PARAMS',
      'active-work': 'BOT_ACTIVE_WORK',
      'rollover-in-progress': 'BOT_ROLLOVER_IN_PROGRESS',
    } as const;
    const mapped = codes[error.code];
    throw new BotDomainError(
      mapped,
      sanitizePublicFailureReason({ code: mapped, fallbackCode: mapped }),
    );
  }
  throw new BotDomainError(
    'PERSISTENCE_UNAVAILABLE',
    'Bot run storage is unavailable.',
  );
}
