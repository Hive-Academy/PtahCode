import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PERSISTENCE_TOKENS,
  type BotRepository,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import {
  BOTS_TOKENS,
  type BotCatalogPort,
  type BotDelegationCallerPort,
  type BotExecutionAvailabilityPredicate,
  type BotSessionHostPort,
  type BotSourceReaderPort,
  type BotWorkspaceAuthorizationPort,
} from './bot-ports';
import {
  BotApplicationService,
  resolveBotExecutionAvailability,
  type BotApplicationDependencies,
  type BotRetentionParticipant,
} from './bot-application.service';
import {
  BotConversationService,
  type BotConversationDependencies,
} from './bot-conversation.service';
import {
  BotDelegationService,
  type BotDelegationDependencies,
} from './bot-delegation.service';
import { BotRunRetentionParticipant } from './bot-run-retention';

export interface RegisterBotsServicesDependencies extends Partial<BotApplicationDependencies> {
  runRepository?: BotRunRepository;
  sessionHost?: BotSessionHostPort;
  hostPid?: BotConversationDependencies['hostPid'];
  hostStartedAt?: BotConversationDependencies['hostStartedAt'];
  summarizeTimeoutMs?: BotConversationDependencies['summarizeTimeoutMs'];
  rolloverTimeoutMs?: BotConversationDependencies['rolloverTimeoutMs'];
  /** Push listener for `bots:conversation-changed` snapshots. */
  onConversationChanged?: BotConversationDependencies['onConversationChanged'];
  delegationCaller?: BotDelegationCallerPort;
  delegationLimits?: BotDelegationDependencies['limits'];
}

/**
 * Builds the single availability predicate shared by `BotApplicationService`
 * (`list`/`get`) and RPC execution admission (`bots:start`, `bots:message`,
 * `bots:rollover`).
 */
export function createBotExecutionAvailabilityPredicate(
  container: DependencyContainer,
  deps: Pick<
    RegisterBotsServicesDependencies,
    'executionAvailable' | 'sessionHost' | 'runRepository'
  > = {},
): BotExecutionAvailabilityPredicate {
  if (deps.executionAvailable !== undefined) {
    return resolveBotExecutionAvailability(deps.executionAvailable);
  }
  return () =>
    container.isRegistered(BOTS_TOKENS.CONVERSATION, true) &&
    (deps.sessionHost !== undefined ||
      container.isRegistered(BOTS_TOKENS.SESSION_HOST, true)) &&
    (deps.runRepository !== undefined ||
      container.isRegistered(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, true));
}

/** Resolves dependencies only on first application or conversation use in either host. */
export function registerBotsServices(
  container: DependencyContainer,
  deps: RegisterBotsServicesDependencies = {},
): void {
  container.register<BotApplicationService>(BOTS_TOKENS.APPLICATION, {
    useFactory: instanceCachingFactory((c) => {
      const participants =
        deps.retentionParticipants ??
        resolveRetentionParticipants(c, deps.runRepository);
      return new BotApplicationService({
        repository:
          deps.repository ??
          c.resolve<BotRepository>(PERSISTENCE_TOKENS.BOT_REPOSITORY),
        sourceReader:
          deps.sourceReader ??
          c.resolve<BotSourceReaderPort>(BOTS_TOKENS.SOURCE_READER),
        catalog: deps.catalog ?? c.resolve<BotCatalogPort>(BOTS_TOKENS.CATALOG),
        workspaceAuthorization:
          deps.workspaceAuthorization ??
          c.resolve<BotWorkspaceAuthorizationPort>(
            BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          ),
        // No registration resolves to none, which delete refuses (fail closed).
        retentionParticipants: participants,
        logger:
          deps.logger ??
          (c.isRegistered(TOKENS.LOGGER)
            ? c.resolve<Logger>(TOKENS.LOGGER)
            : undefined),
        executionAvailable: createBotExecutionAvailabilityPredicate(c, deps),
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.newId === undefined ? {} : { newId: deps.newId }),
      });
    }),
  });

  container.register<BotConversationService>(BOTS_TOKENS.CONVERSATION, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotConversationService({
          botRepository:
            deps.repository ??
            c.resolve<BotRepository>(PERSISTENCE_TOKENS.BOT_REPOSITORY),
          runRepository:
            deps.runRepository ??
            c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY),
          workspaceAuthorization:
            deps.workspaceAuthorization ??
            c.resolve<BotWorkspaceAuthorizationPort>(
              BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
            ),
          sessionHost:
            deps.sessionHost ??
            c.resolve<BotSessionHostPort>(BOTS_TOKENS.SESSION_HOST),
          logger:
            deps.logger ??
            (c.isRegistered(TOKENS.LOGGER)
              ? c.resolve<Logger>(TOKENS.LOGGER)
              : undefined),
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(deps.newId === undefined ? {} : { newId: deps.newId }),
          ...(deps.hostPid === undefined ? {} : { hostPid: deps.hostPid }),
          ...(deps.hostStartedAt === undefined
            ? {}
            : { hostStartedAt: deps.hostStartedAt }),
          ...(deps.onConversationChanged === undefined
            ? {}
            : { onConversationChanged: deps.onConversationChanged }),
          ...(deps.summarizeTimeoutMs === undefined
            ? {}
            : { summarizeTimeoutMs: deps.summarizeTimeoutMs }),
          ...(deps.rolloverTimeoutMs === undefined
            ? {}
            : { rolloverTimeoutMs: deps.rolloverTimeoutMs }),
        }),
    ),
  });

  container.register<BotDelegationService>(BOTS_TOKENS.DELEGATION, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDelegationService({
          conversations: c.resolve<BotConversationService>(
            BOTS_TOKENS.CONVERSATION,
          ),
          caller:
            deps.delegationCaller ??
            c.resolve<BotDelegationCallerPort>(BOTS_TOKENS.DELEGATION_CALLER),
          ...(deps.delegationLimits === undefined
            ? {}
            : { limits: deps.delegationLimits }),
          ...(deps.newId === undefined ? {} : { newId: deps.newId }),
          logger:
            deps.logger ??
            (c.isRegistered(TOKENS.LOGGER)
              ? c.resolve<Logger>(TOKENS.LOGGER)
              : undefined),
        }),
    ),
  });
}

function resolveRetentionParticipants(
  c: DependencyContainer,
  runRepositoryOverride?: BotRunRepository,
): BotRetentionParticipant[] {
  const registered = c.isRegistered(BOTS_TOKENS.RETENTION_PARTICIPANT, true)
    ? c.resolveAll<BotRetentionParticipant>(BOTS_TOKENS.RETENTION_PARTICIPANT)
    : [];
  const hasHistoryOwner = registered.some((p) => p.ownsHistory === true);
  if (hasHistoryOwner) return registered;

  const runRepo =
    runRepositoryOverride ??
    (c.isRegistered(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, true)
      ? c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)
      : undefined);
  if (!runRepo) return registered;

  return [...registered, new BotRunRetentionParticipant(runRepo)];
}
